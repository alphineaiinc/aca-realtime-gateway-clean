"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const jwt = require("jsonwebtoken");
const { PGlite } = require("@electric-sql/pglite");
const readiness = require("../src/security/pilotReadiness");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { buildWorkflowDefinition } = require("../src/voice/workflowDefinitionCatalog");
const { createSchedulingRecovery } = require("../src/voice/schedulingRecovery");
const { prepareSchedulingRequest, dispatchSchedulingReceipt } = require("../src/voice/schedulingProvider");
const { getCommercialReadiness } = require("../src/analytics/commercialReadiness");

let db, pool;
const endpoint = JSON.stringify({ 7: "https://seven.example.test/scheduling" });
const schema = { ...buildWorkflowDefinition("generic"), cluster_id: "fixture_cancel",
  intents: [{ intent: "cancel", required_slots: ["name"], optional_slots: [], confirmation_slots: ["name"],
    scheduling: { operation: "cancel", reference_slot: "name" } }] };
const requirement = { businessName: "Fixture Seven", region: "CA", language: "en-CA",
  requirements: "Fixture instructions.", workflow: { id: schema.cluster_id, version: 1 },
  requiredFields: { cancel: ["name"] }, knowledgeEntryIds: ["7"], escalationPolicyRef: "fixture/escalate",
  integration: { operations: ["cancel"], durableRecovery: true } };
const environment = () => ({ ACA_PILOT_READINESS_ENABLED: "true", ACA_PILOT_MANAGED_TENANTS: "[7]",
  ACA_PILOT_PROPOSED_SCHEDULING_ENDPOINTS: endpoint, ACA_SCHEDULING_PROVIDER_ENDPOINTS: endpoint,
  ACA_SCHEDULING_RECOVERY_ENABLED: "true" });
const query = (...args) => db.query(...args);

before(async () => {
  db = new PGlite();
  await db.exec(`CREATE TABLE master_tenants (id int PRIMARY KEY,business_name text,preferred_lang text,region text);
    INSERT INTO master_tenants VALUES (7,'Fixture Seven','en-CA','CA'),(9,'Fixture Nine','fr-CA','CA');
    CREATE TABLE kb_entries(id bigint PRIMARY KEY,tenant_id bigint,query_text text,answer text,embedding text);
    INSERT INTO kb_entries VALUES (7,7,'Fixture knowledge','Fixture answer','fixture')`);
  for (const file of ["007_secure_voice_routing.sql", "009_customer_requests.sql", "010_notification_recipients.sql",
    "011_verified_business_login.sql", "draft_aca_scheduling_recovery.sql", "draft_aca_pilot_readiness.sql",
    "draft_aca_pilot_dispatch_fence.sql", "draft_aca_integrated_dispatch_acceptance.sql"]) await db.exec(fs.readFileSync(path.join(__dirname, "../migrations", file), "utf8"));
  await query("INSERT INTO voice_workflow_definitions VALUES ($1,1,$2,true)", [schema.cluster_id, JSON.stringify(schema)]);
  await db.exec(`INSERT INTO tenant_workflow_configs VALUES (7,'fixture_cancel',1,true);
    INSERT INTO tenant_workflow_configs VALUES (9,'fixture_cancel',1,true);
    INSERT INTO tenant_phone_numbers VALUES ('+14165550107',7,true),('+14165550109',9,true);
    INSERT INTO aca_notification_recipients VALUES (7,'seven@example.test',NOW(),true);
    INSERT INTO aca_business_identities VALUES ('seven@example.test',7,NOW(),true),('nine@example.test',9,NOW(),true)`);
  // Embedded PostgreSQL has one connection. Serialize synthetic client lifetimes,
  // and assert the real tenant row lock is taken before the provider stub runs.
  let handoff = Promise.resolve();
  pool = {
    query,
    connect: async () => {
      const next = handoff;
      let release;
      handoff = new Promise(resolve => { release = resolve; });
      await next;
      return { query, release };
    },
  };
});
after(async () => { await db?.close(); });

async function transact(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const value = await work(client.query);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
async function authorize(env, expectedRevision) {
  const proposal = await readiness.propose(pool, 7, { expectedRevision, requirements: requirement }, env);
  const verification = await readiness.verify(pool, 7, {
    revision: proposal.revision, requirementsDigest: proposal.requirementsDigest, approvalRef: "fixture/config",
  }, env);
  const selected = { revision: verification.revision, verificationDigest: verification.verificationDigest };
  env.ACA_PILOT_CONNECTION_AUTHORIZATIONS = JSON.stringify({ 7: { ...selected, authorizationRef: "fixture/release" } });
  return selected;
}
async function caller(n, tenant = 7) {
  return createTenantResolver({ query })({ calledNumber: "+1416555010" + tenant, callSid: "CA" + String(n).padStart(32, "0") });
}

test("ACA050 fence orders revocation after active dispatch and permits only original-endpoint read-only recovery", async () => {
  const env = environment();
  const approval = await authorize(env, 0);
  const context = await caller(701);
  const request = prepareSchedulingRequest(context, "cancel", { name: "synthetic-private-reference" });
  let started, finish;
  const entered = new Promise(resolve => { started = resolve; });
  const fetches = [];
  const statements = [];
  const providerOptions = { env, readinessQuery: query, readinessPool: {
    connect: async () => {
      const client = await pool.connect();
      return { ...client, query: (text, params) => { statements.push(text); return client.query(text, params); } };
    },
  }, fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body);
    fetches.push(body);
    if (body.operation === "cancel") {
      assert.ok(statements.some(sql => sql.includes("master_tenants") && sql.includes("FOR UPDATE")));
      started();
      await new Promise(resolve => { finish = resolve; });
      return new Response(null, { status: 202 });
    }
    assert.deepEqual(Object.keys(body).sort(), ["fenceVersion", "idempotencyKey", "mutationOperation", "operation",
      "providerBinding", "requestHash", "tenantId"]);
    return new Response(JSON.stringify({ tenantId: 7, operation: "cancel", requestHash: body.requestHash,
      idempotencyKey: body.idempotencyKey, receiptId: "fixture-reconciled", status: "cancelled" }));
  } };
  const store = createSchedulingRecovery({ query, transact, providerOptions });
  assert.equal((await dispatchSchedulingReceipt(context, request, providerOptions)).status, "not_configured");
  const pending = store.submit(context, request);
  await Promise.race([entered, pending.then(() => assert.fail("mutation failed to enter the fence"))]);
  let revoked = false;
  const revoking = readiness.revoke(pool, 7, approval).then(() => { revoked = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(revoked, false);
  finish();
  assert.equal((await pending).status, "unconfirmed");
  await revoking;
  const other = await caller(702);
  assert.equal((await store.submit(other, prepareSchedulingRequest(other, "cancel", { name: "another" }))).status, "not_configured");
  assert.equal(fetches.length, 1);

  const journal = (await query("SELECT * FROM aca_scheduling_transactions")).rows[0];
  assert.doesNotMatch(journal.payload, /synthetic-private-reference/);
  const proof = JSON.parse(journal.payload);
  assert.equal(proof.id, journal.id);
  assert.equal(proof.revision, approval.revision);
  assert.equal(proof.verificationDigest, approval.verificationDigest);
  assert.equal(proof.requestHash, request.requestHash);
  assert.equal(proof.idempotencyKey, request.idempotencyKey);
  await assert.rejects(query("UPDATE aca_scheduling_transactions SET payload='{}' WHERE id=$1", [journal.id]), /IMMUTABLE_PILOT_DISPATCH_PROOF/);
  env.ACA_PILOT_READINESS_ENABLED = "false";
  assert.equal((await store.submit(other, prepareSchedulingRequest(other, "cancel", { name: "another" }))).status, "not_configured");
  delete env.ACA_PILOT_CONNECTION_AUTHORIZATIONS;
  const restarted = createSchedulingRecovery({ query, transact, providerOptions });
  assert.equal(await restarted.reconcile(9, journal.id), null);
  env.ACA_SCHEDULING_PROVIDER_ENDPOINTS = '{"7":"https://different.example.test/scheduling"}';
  assert.equal((await restarted.reconcile(7, journal.id)).status, "unconfirmed");
  assert.equal(fetches.length, 1);
  env.ACA_SCHEDULING_PROVIDER_ENDPOINTS = endpoint;
  assert.equal((await restarted.reconcile(7, journal.id)).status, "cancelled");
  assert.deepEqual(fetches.map(entry => entry.operation), ["cancel", "reconcile"]);
});

test("ACA050 fence rejects configuration changes between committed reservation and dispatch", async () => {
  const env = environment();
  const prior = (await readiness.status(query, 7, env)).revision;
  const approval = await authorize(env, prior);
  const context = await caller(703);
  const request = prepareSchedulingRequest(context, "cancel", { name: "synthetic-race-reference" });
  let calls = 0;
  const store = createSchedulingRecovery({ query, transact: async work => {
    const output = await transact(work);
    await readiness.propose(pool, 7, { expectedRevision: approval.revision, requirements: requirement }, env);
    return output;
  }, providerOptions: { env, readinessQuery: query, readinessPool: pool, fetchImpl: () => {
    calls++;
    throw Error("unexpected provider call");
  } } });
  assert.equal((await store.submit(context, request)).status, "unconfirmed");
  const { rows } = await query("SELECT payload,receipt FROM aca_scheduling_transactions WHERE call_sid=$1", [context.callSid]);
  assert.equal(JSON.parse(rows[0].payload).revision, approval.revision);
  assert.equal(rows[0].receipt, null);
  assert.equal(calls, 0);
});

test("ACA065 removes support message content from the general tenant request view", async () => {
  await query(`INSERT INTO aca_customer_requests (tenant_id,call_sid,workflow_id,workflow_version,intent,details)
    VALUES (7,'SUP-fixture','fixture_cancel',1,'customer_support','{"message":"SYNTHETIC PRIVATE SUPPORT MESSAGE"}'),
      (7,'CA-fixture','fixture_cancel',1,'capture_request','{"action":"fixture"}'),
      (9,'SUP-fixture','fixture_cancel',1,'customer_support','{"message":"OTHER TENANT"}')`);
  const filename = path.join(__dirname, "../src/routes/tenant.js");
  const real = createRequire(filename);
  const module = { exports: {} };
  const secret = "synthetic-final-gap-business-jwt";
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module, exports: module.exports, process: { env: { JWT_SECRET: secret } },
    require: name => name === "../db/pool" ? pool : name === "../security/ingressLimit" ?
      { ingressLimit: () => (_req, _res, next) => next() } : real(name),
  });
  const route = module.exports.stack.find(layer => layer.route?.path === "/requests" && layer.route.methods.get).route;
  const token = jwt.sign({ tenant_id: 7, purpose: "verified_business" }, secret,
    { subject: "seven@example.test", issuer: "alphine-ai", audience: "aca-business" });
  const req = { headers: { authorization: "Bearer " + token } };
  const res = { set() {}, json(body) { this.body = body; } };
  let action;
  await route.stack.at(-2).handle(req, res, () => { action = route.stack.at(-1).handle(req, res); });
  await action;
  assert.equal(res.body.requests.length, 2);
  assert.equal(res.body.requests.find(r => r.intent === "customer_support").details, null);
  assert.deepEqual(res.body.requests.find(r => r.intent === "capture_request").details, { action: "fixture" });
});

test("ACA081 a price approval reference alone cannot produce an approved commercial claim", async () => {
  const config = JSON.stringify({ 7: { "2026-11": { subscription: {
    monthlyCents: "111", status: "owner_approved", approvalRef: "fixture-unverified",
  } } } });
  const result = await getCommercialReadiness({ query: () => assert.fail("no billing query expected") }, 7, "2026-11", config);
  assert.equal(result.subscription.status, "approval_unverified");
  assert.equal(result.subscription.approvalRef, "fixture-unverified");
});

test("ACA045/046/086 rejects evaluation-only locales before reaching voice adapters without inferring language from country", async () => {
  const resolve = language => createTenantResolver({ query: async sql => ({
    rows: sql.includes("tenant_phone_numbers") ?
      [{ tenant_id: 7, is_active: true, preferred_lang: language, region: "NG" }] :
      [{ workflow_id: schema.cluster_id, workflow_version: 1, is_active: true, definition_active: true, schema_json: schema }],
  }) })({ calledNumber: "+2348031234567", callSid: "CA" + "a".repeat(32) });
  for (const locale of ["en-NG", "en-Latn-NG", "pcm", "pcm-NG"]) {
    assert.equal((await resolve(locale)).reason, "VOICE_LOCALE_UNVERIFIED");
  }
  assert.equal((await resolve("en-GB")).languageCode, "en-GB");
  assert.equal((await resolve("fr-CA")).languageCode, "fr-CA");
});

test("ACA065 ordinary durable scheduling stores only receipt context and reconciles without original caller details", async () => {
  const context = await caller(705, 9);
  const request = prepareSchedulingRequest(context, "cancel", { name: "unique-synthetic-private-reference" });
  const operations = [];
  const providerOptions = { env: { ACA_SCHEDULING_PROVIDER_ENDPOINTS: '{"9":"https://nine.example.test/scheduling"}' }, fetchImpl: (_url, options) => {
    const body = JSON.parse(options.body);
    operations.push(body.operation);
    if (body.operation === "cancel") return new Response(null, { status: 202 });
    return new Response(JSON.stringify({ tenantId: 9, operation: "cancel", requestHash: body.requestHash,
      idempotencyKey: body.idempotencyKey, receiptId: "fixture-ordinary", status: "cancelled" }));
  } };
  const store = createSchedulingRecovery({ query, transact, providerOptions });
  assert.equal((await store.submit(context, request)).status, "unconfirmed");
  const { rows } = await query("SELECT id,payload FROM aca_scheduling_transactions WHERE call_sid=$1", [context.callSid]);
  assert.doesNotMatch(rows[0].payload, /unique-synthetic-private-reference|"details"/);
  assert.equal(JSON.parse(rows[0].payload).requestHash, request.requestHash);
  assert.equal((await store.reconcile(9, rows[0].id)).status, "cancelled");
  assert.deepEqual(operations, ["cancel", "reconcile"]);
});

test("integrated acceptance keeps persisted enrollment and revocation when pilot environment controls disappear", async () => {
  const env = environment();
  const previous = await readiness.status(query, 7, env);
  const approval = await authorize(env, previous.revision);
  assert.equal((await readiness.status(query, 7, env)).dispatchAuthority, "authorized");
  const context = await caller(800);
  const request = prepareSchedulingRequest(context, "cancel", { name: "fixture-enrolled" });
  let calls = 0;
  const endpointOnly = { ...env, ACA_PILOT_READINESS_ENABLED: "false" };
  assert.equal((await dispatchSchedulingReceipt(context, request, {
    env: endpointOnly, readinessQuery: query, readinessPool: pool, fetchImpl: () => { calls++; },
  })).status, "not_configured");
  await readiness.revoke(pool, 7, approval);
  const revoked = await readiness.status(query, 7, env);
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.configurationStatus, "verified");
  assert.equal(revoked.dispatchAuthority, "revoked");
  assert.equal(Object.hasOwn(revoked, "verificationDigest"), false);
  const disabledEnv = { ACA_SCHEDULING_PROVIDER_ENDPOINTS: endpoint };
  const options = { env: disabledEnv, readinessQuery: query, readinessPool: pool, fetchImpl: () => { calls++; } };
  assert.equal((await dispatchSchedulingReceipt(context, request, options)).status, "not_configured");
  const store = createSchedulingRecovery({ query, transact, providerOptions: options });
  assert.equal((await store.submit(context, request)).status, "not_configured");
  assert.equal((await readiness.status(query, 7, disabledEnv)).dispatchAuthority, "revoked");
  assert.equal(calls, 0);

  const unmanaged = await caller(801, 9);
  const standalone = prepareSchedulingRequest(unmanaged, "cancel", { name: "fixture-unmanaged" });
  const unmanagedEnv = { ACA_SCHEDULING_PROVIDER_ENDPOINTS: '{"9":"https://nine.example.test/scheduling"}' };
  const unmanagedOptions = { ...options, env: unmanagedEnv, fetchImpl: () => {
    calls++;
    return new Response(JSON.stringify({ tenantId: 9, operation: "cancel", requestHash: standalone.requestHash,
      idempotencyKey: standalone.idempotencyKey, receiptId: "fixture-legacy", status: "cancelled" }));
  } };
  assert.equal((await dispatchSchedulingReceipt(unmanaged, standalone, unmanagedOptions)).status, "cancelled");
  assert.equal((await dispatchSchedulingReceipt(unmanaged, standalone, {
    ...unmanagedOptions, readinessQuery: () => { throw Error("synthetic readiness database failure"); },
  })).status, "unconfirmed");
  unmanagedEnv.ACA_PILOT_MANAGED_TENANTS = "[9]";
  assert.equal((await dispatchSchedulingReceipt(unmanaged, standalone, unmanagedOptions)).status, "not_configured");
  delete unmanagedEnv.ACA_PILOT_MANAGED_TENANTS;
  assert.equal((await dispatchSchedulingReceipt(unmanaged, standalone, unmanagedOptions)).status, "not_configured");
  assert.equal((await query("SELECT 1 FROM aca_pilot_managed_tenants WHERE tenant_id=9")).rows.length, 1);
  assert.equal(calls, 1);
});

test("integrated acceptance suppresses preclaim reconciliation and dispatch after locally recorded terminal rejection", async () => {
  const env = environment();
  const previous = await readiness.status(query, 7, env);
  await authorize(env, previous.revision);
  const context = await caller(802);
  const request = prepareSchedulingRequest(context, "cancel", { name: "fixture-pre-dispatch" });
  const operations = [];
  const options = { env, readinessQuery: query, readinessPool: pool, fetchImpl: (_url, input) => {
    const incoming = JSON.parse(input.body);
    operations.push(incoming.operation);
    return new Response(JSON.stringify({ tenantId: 7, operation: "cancel", requestHash: request.requestHash,
      idempotencyKey: request.idempotencyKey, receiptId: "fixture-provider-terminal-rejection", status: "rejected",
      fenceVersion: incoming.fenceVersion, providerBinding: incoming.providerBinding, terminalRejectionFenced: true }));
  } };
  const recovered = createSchedulingRecovery({ query, transact, providerOptions: options });
  let transactions = 0;
  const active = createSchedulingRecovery({ query, providerOptions: options, transact: async work => {
    const result = await transact(work);
    transactions++;
    if (transactions <= 2) {
      const row = (await query("SELECT id,dispatch_claimed_at FROM aca_scheduling_transactions WHERE call_sid=$1",
        [context.callSid])).rows[0];
      if (transactions === 1) {
        assert.equal(row.dispatch_claimed_at, null);
        assert.equal((await recovered.reconcile(7, row.id)).status, "unconfirmed");
        assert.deepEqual(operations, []);
      } else {
        assert.ok(row.dispatch_claimed_at);
        assert.equal(await recovered.reconcile(9, row.id), null);
        assert.equal((await recovered.reconcile(7, row.id)).status, "rejected");
      }
    }
    return result;
  } });
  assert.equal((await active.submit(context, request)).status, "rejected");
  assert.deepEqual(operations, ["reconcile"]);
  assert.equal((await active.submit(context, request)).status, "rejected");
  assert.deepEqual(operations, ["reconcile"]);
});
