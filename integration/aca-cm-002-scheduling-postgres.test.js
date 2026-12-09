"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { once, EventEmitter } = require("node:events");
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { before, after, test } = require("node:test");
const tls = require("node:tls");
const { Pool } = require("pg");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { createSchedulingRecovery } = require("../src/voice/schedulingRecovery");
const { prepareSchedulingRequest, describeSchedulingEndpoint, receiptFenceVersion, reconcileSchedulingReceipt } =
  require("../src/voice/schedulingProvider");
const { createSchedulingProviderFence } = require("../src/voice/schedulingProviderFence");

const tenant = 7;
const env = { ACA_SCHEDULING_PROVIDER_ENDPOINTS: '{"7":"https://scheduling.example.test/original"}' };
const providerBinding = describeSchedulingEndpoint(tenant, env);
const schema = {
  cluster_id: "fence_fixture", version: 1,
  slot_definitions: { reference: { type: "string" }, date: { type: "date" } },
  intents: [
    { intent: "cancel", scheduling: { operation: "cancel", reference_slot: "reference" }, required_slots: ["reference"] },
    { intent: "reschedule", scheduling: { operation: "reschedule", reference_slot: "reference" }, required_slots: ["reference", "date"] },
  ].map(intent => ({ ...intent, optional_slots: [], confirmation_slots: intent.required_slots })),
  intake_profile: { required: ["reference", "date"], optional: [], slotQuestions: { reference: "Reference?", date: "Date?" } },
};
const resolve = createTenantResolver({ query: async sql => ({
  rows: sql.includes("tenant_phone_numbers") ? [{ tenant_id: tenant, is_active: true }] : [{
    workflow_id: schema.cluster_id, workflow_version: schema.version, is_active: true, definition_active: true, schema_json: schema,
  }],
}) });
const contextFor = number => resolve({ calledNumber: "+14165550107", callSid: "CA" + String(number).padStart(32, "0") });
const slots = { reference: "fixture-reference", date: "2026-12-09" };
const mutationEnvelope = request => ({ ...request, fenceVersion: receiptFenceVersion, providerBinding });
const lookupEnvelope = request => ({ tenantId: request.tenantId, operation: "reconcile", mutationOperation: request.operation,
  idempotencyKey: request.idempotencyKey, requestHash: request.requestHash, fenceVersion: receiptFenceVersion, providerBinding });

let directory, pgCtl, started, firstGateway, secondGateway, providerDb;
function transact(pool, mode, work) {
  return pool.connect().then(async client => {
    try {
      await client.query("BEGIN " + mode);
      await client.query("SET LOCAL statement_timeout = '10s'");
      const outcome = await work(client.query.bind(client));
      await client.query("COMMIT");
      return outcome;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
}

before(async () => {
  const bin = process.env.ACA_CM002_PG_BIN;
  assert.ok(bin, "Set ACA_CM002_PG_BIN to a local PostgreSQL 17 bin directory");
  pgCtl = path.join(bin, "pg_ctl");
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "aca-cm002-pg-"));
  const data = path.join(directory, "data");
  execFileSync(path.join(bin, "initdb"), ["-D", data, "-U", "fixture_admin", "--auth=trust", "--no-locale"], { stdio: "pipe" });
  execFileSync(pgCtl, ["-D", data, "-l", path.join(directory, "postgres.log"),
    "-o", "-c listen_addresses='' -p 5432 -k " + directory, "-w", "start"], { stdio: "pipe" });
  started = true;

  const settings = { host: directory, port: 5432, user: "fixture_admin", database: "postgres", max: 4, ssl: false };
  firstGateway = new Pool(settings);
  secondGateway = new Pool(settings);
  providerDb = new Pool(settings);
  const { rows } = await firstGateway.query("SELECT current_setting('server_version_num')::int AS version");
  assert.equal(Math.trunc(rows[0].version / 10000), 17);
  await firstGateway.query("CREATE TABLE public.master_tenants (id INTEGER PRIMARY KEY); INSERT INTO master_tenants VALUES (7), (9)");
  for (const name of ["007_secure_voice_routing.sql", "009_customer_requests.sql", "draft_aca_scheduling_recovery.sql",
    "draft_aca_pilot_readiness.sql", "draft_aca_pilot_dispatch_fence.sql", "draft_aca_integrated_dispatch_acceptance.sql",
    "draft_aca_provider_scheduling_fence.sql"]) {
    await firstGateway.query(fs.readFileSync(path.join(__dirname, "../migrations", name), "utf8"));
  }
  await firstGateway.query("INSERT INTO voice_workflow_definitions VALUES ($1,1,$2,true)", [schema.cluster_id, JSON.stringify(schema)]);
  await providerDb.query("CREATE TABLE fixture_mutations (call_sid TEXT PRIMARY KEY, tenant_id INTEGER NOT NULL)");
});
after(async () => {
  await Promise.all([firstGateway, secondGateway, providerDb].filter(Boolean).map(pool => pool.end()));
  if (started) execFileSync(pgCtl, ["-D", path.join(directory, "data"), "-m", "fast", "-w", "stop"], { stdio: "pipe" });
  if (directory) fs.rmSync(directory, { recursive: true, force: true });
});

function provider(applyMutation, binding = providerBinding) {
  return createSchedulingProviderFence({
    query: (sql, values) => transact(providerDb, "READ ONLY", run => run(sql, values)),
    transact: work => transact(providerDb, "READ WRITE", work),
    providerBinding: binding, applyMutation,
  });
}

function recovery(pool, fetchImpl, options = {}) {
  return createSchedulingRecovery({
    query: pool.query.bind(pool),
    transact: work => transact(pool, "READ WRITE", work),
    providerOptions: { env, fetchImpl, ...options },
  });
}

test("provider rejection is immutable and rolls back attempted effects while duplicate writers and lookup race", async () => {
  const context = await contextFor(901);
  const request = prepareSchedulingRequest(context, "cancel", slots);
  const incoming = mutationEnvelope(request);
  const reconcile = lookupEnvelope(request);
  const barrier = new EventEmitter();
  const attempted = once(barrier, "attempted");
  let applyCalls = 0;
  const driver = provider(async (run, payload) => {
    ++applyCalls;
    await run("INSERT INTO fixture_mutations VALUES ($1,$2)", [payload.callSid, payload.tenantId]);
    const release = once(barrier, "release");
    barrier.emit("attempted");
    await release;
    return { status: "rejected" };
  });
  assert.equal(await driver(9, incoming, request.idempotencyKey), null);
  assert.equal(await driver(tenant, incoming, "incorrect-header"), null);
  assert.equal(await driver(tenant, { ...incoming, providerBinding: "a".repeat(64) }, request.idempotencyKey), null);
  assert.equal(await driver(tenant, { ...incoming, details: { reference: "altered" } }, request.idempotencyKey), null);
  const first = driver(tenant, incoming, request.idempotencyKey);
  // The provider has an uncommitted candidate effect. Lookup must never manufacture a rejection.
  await Promise.race([attempted, first.then(() => assert.fail("provider did not reach its mutation transaction"))]);
  const late = provider(() => assert.fail("rejection must fence the second provider instance"));
  const duplicates = [late(tenant, incoming, request.idempotencyKey), late(tenant, incoming, request.idempotencyKey)];
  try {
    assert.equal(await driver(tenant, reconcile, request.idempotencyKey), null);
    assert.equal(applyCalls, 1);
  } finally {
    barrier.emit("release");
  }
  const [terminal, repeat, later] = await Promise.all([first, ...duplicates]);
  assert.equal(terminal.status, "rejected");
  assert.equal(terminal.terminalRejectionFenced, true);
  assert.deepEqual(repeat, terminal);
  assert.deepEqual(later, terminal);
  assert.deepEqual(await late(tenant, reconcile, request.idempotencyKey), terminal);
  assert.equal(await late(tenant, { ...reconcile, requestHash: "b".repeat(64) }, request.idempotencyKey), null);
  assert.equal(await late(tenant, { ...reconcile, mutationOperation: "reschedule" }, request.idempotencyKey), null);
  assert.equal(await late(9, { ...reconcile, tenantId: 9 }, request.idempotencyKey), null);
  const alternate = provider(() => assert.fail("alternate endpoint has no record"), "a".repeat(64));
  assert.equal(await alternate(tenant, { ...reconcile, providerBinding: "a".repeat(64) }, request.idempotencyKey), null);
  const changed = prepareSchedulingRequest(context, "cancel", { reference: "new-payload" });
  assert.equal(changed.idempotencyKey, request.idempotencyKey);
  assert.equal(await late(tenant, mutationEnvelope(changed), request.idempotencyKey), null);
  assert.equal((await providerDb.query("SELECT 1 FROM fixture_mutations WHERE call_sid=$1", [context.callSid])).rowCount, 0);
  await assert.rejects(providerDb.query("DELETE FROM aca_provider_scheduling_receipts WHERE idempotency_key=$1",
    [request.idempotencyKey]), /IMMUTABLE_PROVIDER_SCHEDULING_RECEIPT/);
});

test("separate gateway workers keep a busy lookup uncertain and recover a committed mutation after lost HTTPS response", async t => {
  const context = await contextFor(902);
  const request = prepareSchedulingRequest(context, "cancel", slots);
  const barrier = new EventEmitter();
  const entered = once(barrier, "entered");
  const operations = [];
  const failures = [];
  const keyPath = path.join(directory, "fixture.key");
  const certPath = path.join(directory, "fixture.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", keyPath, "-out", certPath], { stdio: "pipe" });
  const cert = fs.readFileSync(certPath, "utf8");
  const roots = tls.getCACertificates("default");
  tls.setDefaultCACertificates([...roots, cert]);
  let driver;
  const server = https.createServer({ key: fs.readFileSync(keyPath), cert }, async (incoming, response) => {
    try {
      assert.equal(incoming.method, "POST");
      assert.equal(incoming.url, "/scheduling");
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      if (body.operation === "reconcile") assert.deepEqual(Object.keys(body).sort(),
        ["fenceVersion", "idempotencyKey", "mutationOperation", "operation", "providerBinding", "requestHash", "tenantId"]);
      operations.push(body.operation);
      const receipt = await driver(tenant, body, incoming.headers["idempotency-key"]);
      if (body.operation === "cancel") response.destroy();
      else response.end(JSON.stringify(receipt));
    } catch (error) {
      failures.push(error);
      response.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    tls.setDefaultCACertificates(roots);
  });
  const settings = { ACA_SCHEDULING_PROVIDER_ENDPOINTS: JSON.stringify({
    [tenant]: "https://127.0.0.1:" + server.address().port + "/scheduling",
  }) };
  driver = provider(async (run, payload) => {
    await run("INSERT INTO fixture_mutations VALUES ($1,$2)", [payload.callSid, payload.tenantId]);
    const released = once(barrier, "release");
    barrier.emit("entered");
    await released;
    return { status: "cancelled" };
  }, describeSchedulingEndpoint(tenant, settings));
  const writer = recovery(firstGateway, undefined, { env: settings });
  const observer = recovery(secondGateway, undefined, { env: settings });
  const submitted = writer.submit(context, request);
  await Promise.race([entered, submitted.then(() => assert.fail("gateway did not reach the provider boundary"))]);
  let pending;
  try {
    pending = (await observer.list(tenant)).find(row => row.status === "unconfirmed");
    assert.ok(pending);
    assert.equal(await observer.reconcile(9, pending.id), null);
    assert.equal((await observer.reconcile(tenant, pending.id)).status, "unconfirmed");
    assert.deepEqual(operations, ["cancel"]);
  } finally {
    barrier.emit("release");
  }
  assert.equal((await submitted).status, "unconfirmed");
  const reconciled = await Promise.all([observer.reconcile(tenant, pending.id), writer.reconcile(tenant, pending.id)]);
  assert.ok(reconciled.some(result => result.status === "cancelled"));
  assert.ok(reconciled.every(result => ["unconfirmed", "cancelled"].includes(result.status)));
  assert.equal((await writer.submit(context, request)).status, "cancelled");
  assert.deepEqual(operations, ["cancel", "reconcile"]);
  assert.deepEqual(failures, []);
  assert.equal((await providerDb.query("SELECT 1 FROM fixture_mutations WHERE call_sid=$1", [context.callSid])).rowCount, 1);
});

test("unfenced or mismatched rejection stays review-only across gateway persistence and endpoint changes", async () => {
  const context = await contextFor(903);
  const request = prepareSchedulingRequest(context, "cancel", slots);
  const bare = { tenantId: tenant, operation: "cancel", requestHash: request.requestHash,
    idempotencyKey: request.idempotencyKey, receiptId: "fixture-legacy-rejection", status: "rejected" };
  const responses = [bare, { ...bare, fenceVersion: 1, providerBinding: "a".repeat(64), terminalRejectionFenced: true }];
  const service = recovery(firstGateway, () => new Response(JSON.stringify(responses.shift())));
  assert.equal((await service.submit(context, request)).status, "unconfirmed");
  const row = (await firstGateway.query("SELECT * FROM aca_scheduling_transactions WHERE call_sid=$1", [context.callSid])).rows[0];
  assert.equal((await service.reconcile(tenant, row.id)).status, "unconfirmed");
  assert.equal(responses.length, 0);
  assert.equal((await firstGateway.query("SELECT receipt FROM aca_scheduling_transactions WHERE id=$1", [row.id])).rows[0].receipt, null);
  const changedEnv = { ...env };
  let lookupsAfterEndpointChange = 0;
  const result = await reconcileSchedulingReceipt(tenant, row, {
    env: changedEnv,
    readinessQuery: async () => {
      changedEnv.ACA_SCHEDULING_PROVIDER_ENDPOINTS = '{"7":"https://scheduling.example.test/changed"}';
      return { rows: [{ has_revisions: false, has_enrollments: false }] };
    },
    fetchImpl: () => { lookupsAfterEndpointChange++; },
  });
  assert.notEqual(changedEnv.ACA_SCHEDULING_PROVIDER_ENDPOINTS, env.ACA_SCHEDULING_PROVIDER_ENDPOINTS);
  assert.equal(lookupsAfterEndpointChange, 0);
  assert.equal(result.status, "unconfirmed");
  // Model an already recorded result from before this change. Keep those bytes intact.
  await firstGateway.query("UPDATE aca_scheduling_transactions SET receipt=$2::jsonb,resolved_at=now() WHERE id=$1",
    [row.id, JSON.stringify(bare)]);
  assert.equal((await service.list(tenant)).find(entry => entry.id === row.id).status, "unconfirmed");
  assert.equal((await service.submit(context, prepareSchedulingRequest(context, "reschedule", slots))).status, "unconfirmed");
  await assert.rejects(service.saveRequest(context, "cancel", slots), /SCHEDULING_REVIEW_REQUIRED/);
  assert.equal((await service.escalate(tenant, row.id)).status, "review_requested");
  assert.deepEqual((await firstGateway.query("SELECT receipt FROM aca_scheduling_transactions WHERE id=$1", [row.id])).rows[0].receipt, bare);
});

test("gateway persists a provider-fenced rejection and allows its existing staff fallback", async () => {
  const context = await contextFor(904);
  const request = prepareSchedulingRequest(context, "cancel", slots);
  const driver = provider(() => ({ status: "rejected" }));
  let posts = 0;
  const service = recovery(firstGateway, async (_url, { body, headers }) => {
    posts++;
    return new Response(JSON.stringify(await driver(tenant, JSON.parse(body), headers["idempotency-key"])));
  });
  assert.equal((await service.submit(context, request)).status, "rejected");
  const row = (await firstGateway.query("SELECT id, receipt FROM aca_scheduling_transactions WHERE call_sid=$1", [context.callSid])).rows[0];
  assert.equal(row.receipt.terminalRejectionFenced, true);
  assert.equal((await service.reconcile(tenant, row.id)).status, "rejected");
  assert.equal(posts, 1);
  assert.ok(await service.saveRequest(context, "cancel", slots));
});
