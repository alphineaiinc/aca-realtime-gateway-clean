"use strict";

const assert = require("node:assert/strict");
const { execFileSync, fork } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { before, after, test } = require("node:test");
const tls = require("node:tls");
const { Pool } = require("pg");
const { createSchedulingProviderFence } = require("../src/voice/schedulingProviderFence");
const { describeSchedulingEndpoint } = require("../src/voice/schedulingProvider");
const { hostedFixture, configuredHostedFixture, verifyHostedFixture } = require("./fixtures/aca-cm-003-target.cjs");

const tenant = 7;
const token = randomBytes(32).toString("hex");
const otherToken = randomBytes(32).toString("hex");
const schema = {
  cluster_id: "hosted_fence_fixture", version: 1,
  slot_definitions: { reference: { type: "string" } },
  intents: [{ intent: "cancel", scheduling: { operation: "cancel", reference_slot: "reference" },
    required_slots: ["reference"], optional_slots: [], confirmation_slots: ["reference"] }],
  intake_profile: { required: ["reference"], optional: [], slotQuestions: { reference: "Reference?" } },
};
const callSid = n => "CA" + String(n).padStart(32, "0");
const observed = [];
const children = [];
let directory, pgCtl, started, pool, server, roots, connection, expiry, workers, endpoints, certificate;
let activeProvider;
const providerFailures = [];

async function transaction(mode, work) {
  if (Date.now() >= Date.parse(expiry)) throw new Error("FIXTURE_WINDOW_CLOSED");
  const client = await pool.connect();
  try {
    await client.query("BEGIN " + mode);
    await client.query("SET LOCAL statement_timeout = '5s'");
    const value = await work(client.query.bind(client));
    if (Date.now() >= Date.parse(expiry)) throw new Error("FIXTURE_WINDOW_CLOSED");
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function send(child, action, data) {
  return new Promise((resolve, reject) => {
    const onExit = () => { child.removeListener("message", onMessage); reject(new Error("FIXTURE_WORKER_EXITED")); };
    const onMessage = ({ result, error }) => { child.removeListener("exit", onExit); error ? reject(new Error(error)) : resolve(result); };
    child.once("exit", onExit);
    child.once("message", onMessage);
    child.send({ action, data });
  });
}

before(async () => {
  const hosted = configuredHostedFixture();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "aca-cm003-"));
  if (hosted) {
    ({ connection, expiresAt: expiry } = hosted);
  } else {
    const bin = process.env.ACA_CM003_PG_BIN;
    assert.ok(bin, "Set ACA_CM003_PG_BIN to a local PostgreSQL 17 bin directory");
    pgCtl = path.join(bin, "pg_ctl");
    const data = path.join(directory, "data");
    execFileSync(path.join(bin, "initdb"), ["-D", data, "-U", "fixture_admin", "--auth=trust", "--no-locale"], { stdio: "pipe" });
    execFileSync(pgCtl, ["-D", data, "-l", path.join(directory, "postgres.log"), "-o",
      "-c listen_addresses='' -p 5432 -k " + directory, "-w", "start"], { stdio: "pipe" });
    started = true;
    connection = { host: directory, port: 5432, database: "postgres", user: "fixture_admin", ssl: false };
    expiry = new Date(Date.now() + 60_000).toISOString();
  }

  pool = new Pool({ ...connection, max: 5 });
  const setup = await pool.connect();
  try {
    if (hosted) {
      // Inspect first. The session lock prevents two fixture setups using the same isolated database.
      await verifyHostedFixture(setup, hosted);
      const { rows } = await setup.query("SELECT pg_try_advisory_lock(140003, 3) AS locked");
      assert.equal(rows[0].locked, true);
      await verifyHostedFixture(setup, hosted);
    }
    const { rows } = await setup.query("SELECT current_setting('server_version_num')::int AS version");
    assert.equal(Math.trunc(rows[0].version / 10_000), 17);
    assert.ok(Date.now() < Date.parse(expiry));
    await setup.query("CREATE TABLE public.master_tenants (id INTEGER PRIMARY KEY); INSERT INTO master_tenants VALUES (7), (9)");
    for (const name of ["007_secure_voice_routing.sql", "009_customer_requests.sql", "draft_aca_scheduling_recovery.sql",
      "draft_aca_pilot_readiness.sql", "draft_aca_pilot_dispatch_fence.sql", "draft_aca_integrated_dispatch_acceptance.sql",
      "draft_aca_provider_scheduling_fence.sql"]) {
      assert.ok(Date.now() < Date.parse(expiry));
      await setup.query(fs.readFileSync(path.join(__dirname, "../migrations", name), "utf8"));
    }
    await setup.query("INSERT INTO voice_workflow_definitions VALUES ($1,1,$2,true)", [schema.cluster_id, JSON.stringify(schema)]);
    await setup.query("CREATE TABLE public.fixture_mutations (call_sid TEXT PRIMARY KEY, tenant_id INTEGER NOT NULL)");
  } finally {
    setup.release(true);
  }

  const key = path.join(directory, "provider-key.pem");
  const cert = path.join(directory, "provider.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "pipe" });
  certificate = fs.readFileSync(cert, "utf8");
  roots = tls.getCACertificates("default");
  tls.setDefaultCACertificates([...roots, certificate]);
  const providers = new Map();
  const principals = new Map([["Bearer " + token, tenant], ["Bearer " + otherToken, 9]]);
  server = https.createServer({ key: fs.readFileSync(key), cert: certificate }, async (incoming, response) => {
    try {
      const principal = principals.get(incoming.headers.authorization);
      if (!principal || Date.now() >= Date.parse(expiry)) {
        response.writeHead(401).end();
        return;
      }
      const provider = providers.get(incoming.url);
      if (!provider || incoming.method !== "POST") {
        response.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      if (principal !== body.tenantId) {
        response.writeHead(403).end();
        return;
      }
      const receipt = await provider(principal, body, incoming.headers["idempotency-key"]);
      observed.push({ path: incoming.url, operation: body.operation, key: body.idempotencyKey });
      response.writeHead(receipt ? 200 : 409, { "content-type": "application/json" }).end(JSON.stringify(receipt));
    } catch {
      providerFailures.push("PROVIDER_FIXTURE_OPERATION_FAILED");
      response.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "https://127.0.0.1:" + server.address().port;
  endpoints = [origin + "/original", origin + "/replacement"];
  for (const endpoint of endpoints) {
    const env = { ACA_SCHEDULING_PROVIDER_ENDPOINTS: JSON.stringify({ [tenant]: endpoint }) };
    providers.set(new URL(endpoint).pathname, createSchedulingProviderFence({
      query: (sql, values) => transaction("READ ONLY", run => run(sql, values)),
      transact: work => transaction("READ WRITE", work),
      providerBinding: describeSchedulingEndpoint(tenant, env),
      applyMutation: async (run, request) => {
        await run("INSERT INTO public.fixture_mutations VALUES ($1,$2)", [request.callSid, request.tenantId]);
        if (request.callSid === activeProvider?.sid) {
          activeProvider.entered.resolve();
          await activeProvider.release.promise;
        }
        return { status: request.callSid === callSid(310) ? "rejected" : "cancelled" };
      },
    }));
  }
  workers = await Promise.all([0, 1].map(async () => {
    const child = fork(path.join(__dirname, "fixtures", "aca-cm-003-gateway-worker.cjs"), [], {
      stdio: ["ignore", "ignore", "ignore", "ipc"], env: { PATH: process.env.PATH },
    });
    children.push(child);
    const identity = await send(child, "start", { connection, tenant, token, certificate, endpoints, expiresAt: expiry, schema });
    return { child, identity };
  }));
  assert.notEqual(workers[0].identity.worker, workers[1].identity.worker);
  assert.notEqual(workers[0].identity.backend, workers[1].identity.backend);
});

after(async () => {
  for (const child of children) child.kill();
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  if (roots) tls.setDefaultCACertificates(roots);
  await pool?.end();
  if (started) execFileSync(pgCtl, ["-D", path.join(directory, "data"), "-m", "fast", "-w", "stop"], { stdio: "pipe" });
  if (directory) fs.rmSync(directory, { recursive: true, force: true });
  assert.deepEqual(providerFailures, []);
});

test("hosted target validator rejects unapproved identity, stale scope and weakened TLS", () => {
  const now = Date.parse("2026-12-09T18:00:00Z");
  const revision = "reference";
  const input = { scope: "isolated_synthetic_scheduling_fixture", sourceCommit: revision,
    approvalRef: "fixture-authorization", runId: "synthetic-run", opensAt: "2026-12-09T17:55:00Z", expiresAt: "2026-12-09T18:05:00Z",
    target: { host: "approved.example.test", port: 5432, database: "aca_cm003_fixture", role: "aca_cm003_fixture_runner" } };
  const url = "postgresql://aca_cm003_fixture_runner:synthetic@approved.example.test/aca_cm003_fixture?sslmode=verify-full";
  assert.equal(hostedFixture(input, url, revision, now).connection.ssl.rejectUnauthorized, true);
  assert.throws(() => hostedFixture(input, url.replace("approved.example.test", "different.example.test"), revision, now), /TARGET_MISMATCH/);
  assert.throws(() => hostedFixture(input, url.replace("verify-full", "require"), revision, now), /TARGET_MISMATCH/);
  assert.throws(() => hostedFixture(input, url.replace("/aca_cm003_fixture", "/aca_main"), revision, now), /TARGET_MISMATCH/);
  assert.throws(() => hostedFixture(input, url.replace("synthetic@", "synthetic%zz@"), revision, now),
    error => error.message === "HOSTED_FIXTURE_TARGET_MISMATCH" && error.input === undefined);
  assert.throws(() => hostedFixture(input, url, "different-revision", now), /APPROVAL_REQUIRED/);
  assert.throws(() => hostedFixture(input, url, revision, now + 360_000), /APPROVAL_REQUIRED/);
});

async function journal(sid) {
  const { rows } = await pool.query("SELECT id,dispatch_claimed_at,receipt FROM aca_scheduling_transactions WHERE call_sid=$1", [sid]);
  assert.equal(rows.length, 1);
  return rows[0];
}

test("provider derives its tenant from authenticated HTTPS ingress and binds the original endpoint", async () => {
  const { outcome, request } = await send(workers[0].child, "submit", { callSid: callSid(310), endpoint: endpoints[0] });
  assert.equal(outcome.status, "rejected");
  const row = await journal(callSid(310));
  const body = { tenantId: tenant, operation: "reconcile", mutationOperation: "cancel", requestHash: request.requestHash,
    idempotencyKey: request.idempotencyKey, fenceVersion: 1, providerBinding: row.receipt.providerBinding };
  const requestLookup = (endpoint, credential) => fetch(endpoint, { method: "POST", redirect: "error",
    headers: { "content-type": "application/json", "idempotency-key": request.idempotencyKey,
      ...(credential ? { authorization: "Bearer " + credential } : {}) }, body: JSON.stringify(body) });
  assert.equal((await requestLookup(endpoints[0])).status, 401);
  assert.equal((await requestLookup(endpoints[0], otherToken)).status, 403);
  assert.equal((await requestLookup(endpoints[1], token)).status, 409);
  const matched = await requestLookup(endpoints[0], token);
  assert.equal(matched.status, 200);
  assert.deepEqual(await matched.json(), row.receipt);
  assert.equal((await pool.query("SELECT 1 FROM fixture_mutations WHERE call_sid=$1", [callSid(310)])).rowCount, 0);
});

test("independent gateway processes handle uncertain claim and receipt commit without replaying the mutation", async () => {
  const lookup = id => send(workers[1].child, "reconcile", { id, endpoint: endpoints[0] });
  const claim = await send(workers[0].child, "submit", { callSid: callSid(311), endpoint: endpoints[0], failAfterCommit: 2 });
  assert.equal(claim.outcome.status, "unconfirmed");
  const claimRow = await journal(callSid(311));
  assert.ok(claimRow.dispatch_claimed_at);
  assert.equal(claimRow.receipt, null);
  assert.equal((await lookup(claimRow.id)).status, "unconfirmed");
  assert.deepEqual(observed.filter(item => item.key === claim.request.idempotencyKey).map(item => item.operation), ["reconcile"]);

  const sid = callSid(312);
  activeProvider = { sid, entered: Promise.withResolvers(), release: Promise.withResolvers() };
  const inFlight = send(workers[0].child, "submit", { callSid: sid, endpoint: endpoints[0], failAfterCommit: 3 });
  try {
    await Promise.race([activeProvider.entered.promise, inFlight.then(() => assert.fail("provider transaction was not reached"))]);
    const pending = await journal(sid);
    assert.equal(pending.receipt, null);
    assert.equal((await lookup(pending.id)).status, "unconfirmed");
  } finally {
    activeProvider.release.resolve();
  }
  const receipt = await inFlight;
  assert.equal(receipt.outcome.status, "unconfirmed");
  const receiptRow = await journal(sid);
  assert.equal(receiptRow.receipt.status, "cancelled");
  assert.equal((await lookup(receiptRow.id)).status, "cancelled");
  assert.deepEqual(observed.filter(item => item.key === receipt.request.idempotencyKey).map(item => item.operation), ["cancel"]);
  assert.equal((await pool.query("SELECT 1 FROM fixture_mutations WHERE call_sid=$1", [sid])).rowCount, 1);
});

test("rollback prerequisite keeps dispatch off while rotation preserves unresolved work for original-endpoint lookup", async () => {
  const sid = callSid(313);
  const { outcome, request } = await send(workers[0].child, "submit", { callSid: sid, endpoint: endpoints[0], failBeforeCommit: 3 });
  assert.equal(outcome.status, "unconfirmed");
  const row = await journal(sid);
  assert.equal(row.receipt, null);
  assert.equal((await send(workers[1].child, "reconcile", { id: row.id, endpoint: endpoints[1] })).status, "unconfirmed");
  const blocked = await send(workers[1].child, "submit", { callSid: callSid(314), endpoint: endpoints[0], recoveryOnly: true });
  assert.equal(blocked.outcome.status, "unconfirmed");
  assert.equal((await pool.query("SELECT 1 FROM aca_scheduling_transactions WHERE call_sid=$1", [callSid(314)])).rowCount, 0);
  assert.equal((await send(workers[1].child, "reconcile", { id: row.id, endpoint: endpoints[0] })).status, "cancelled");
  const activity = observed.filter(item => item.key === request.idempotencyKey).map(item => [item.path, item.operation]);
  assert.deepEqual(activity, [["/original", "cancel"], ["/original", "reconcile"]]);
  assert.equal((await pool.query("SELECT 1 FROM fixture_mutations WHERE call_sid=$1", [sid])).rowCount, 1);
});
