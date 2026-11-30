"use strict";

const assert = require("node:assert/strict");
const { test, before, after } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const jwt = require("jsonwebtoken");
const { PGlite } = require("@electric-sql/pglite");
const { buildWorkflowDefinition } = require("../src/voice/workflowDefinitionCatalog");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { prepareSchedulingRequest, dispatchSchedulingReceipt } = require("../src/voice/schedulingProvider");
const { createSchedulingRecovery } = require("../src/voice/schedulingRecovery");

let db, router, pool;
const endpoints = JSON.stringify({ 7: "https://provider-seven.example.test/scheduling" });
const env = { JWT_SECRET: "fixture-only-business-key", PROVISION_API_KEY: "fixture-only-owner-key",
  ACA_PILOT_MANAGED_TENANTS: "[7]", ACA_SCHEDULING_PROVIDER_ENDPOINTS: endpoints };

const custom = {
  ...buildWorkflowDefinition("generic"), cluster_id: "fixture_booking", scheduling: { timeZone: "America/Toronto" },
  intents: [{
    intent: "book", required_slots: ["date", "time"], optional_slots: [],
    confirmation_slots: ["date", "time"], scheduling: { operation: "book" },
  }],
};

function requirements(tenant) {
  return {
    businessName: tenant === 7 ? "Fixture Seven" : "Fixture Nine",
    region: "CA", language: "en-CA", requirements: "Fixture requirements supplied for review.",
    workflow: { id: tenant === 7 ? "fixture_booking" : "generic", version: 1 },
    requiredFields: tenant === 7 ? { book: ["date", "time"] } : { capture_request: ["date", "time", "name", "phone"] },
    knowledgeEntryIds: [String(tenant)], escalationPolicyRef: "fixture/staff-review",
    integration: tenant === 7 ? { operations: ["book", "quote"], durableRecovery: true } : { operations: [], durableRecovery: false },
  };
}

async function apply(file) {
  return db.exec(fs.readFileSync(path.join(__dirname, "../migrations", file), "utf8"));
}

before(async () => {
  db = new PGlite();
  await db.exec(`CREATE TABLE master_tenants (id integer PRIMARY KEY,business_name text,preferred_lang text,region text);
    INSERT INTO master_tenants VALUES (7,'Fixture Seven','en-CA','CA'), (9,'Fixture Nine','en-CA','CA');
    CREATE TABLE kb_entries (id bigint PRIMARY KEY,tenant_id bigint,query_text text,answer text,embedding text);
    INSERT INTO kb_entries VALUES (7,7,'Fixture KB seven','Fixture answer seven','fixture'),
      (9,9,'Fixture KB nine','Fixture answer nine','fixture')`);
  for (const file of ["007_secure_voice_routing.sql", "009_customer_requests.sql", "010_notification_recipients.sql",
    "011_verified_business_login.sql", "draft_aca_scheduling_recovery.sql", "draft_aca_pilot_readiness.sql",
    "draft_aca_pilot_dispatch_fence.sql"]) await apply(file);
  for (const schema of [custom, buildWorkflowDefinition("generic")]) {
    await db.query("INSERT INTO voice_workflow_definitions VALUES ($1,1,$2,true)", [schema.cluster_id, JSON.stringify(schema)]);
  }
  await db.exec(`INSERT INTO tenant_workflow_configs VALUES (7,'fixture_booking',1,true), (9,'generic',1,false);
    INSERT INTO tenant_phone_numbers VALUES ('+14165550107',7,true);
    INSERT INTO aca_business_identities VALUES
      ('seven@example.test',7,NOW(),true),('nine@example.test',9,NOW(),true);
    INSERT INTO aca_notification_recipients VALUES
      (7,'staff-seven@example.test',NOW(),true),(9,'staff-nine@example.test',NOW(),true)`);

  const filename = path.join(__dirname, "../src/routes/tenant.js");
  const actual = createRequire(filename);
  const module = { exports: {} };
  pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module, exports: module.exports, process: { env }, Buffer,
    require(key) {
      if (key === "../db/pool") return pool;
      if (key === "../security/ingressLimit") return { ingressLimit: () => (_req, _res, next) => next() };
      return actual(key);
    },
  }, { filename });
  router = module.exports;
});
after(async () => { await db?.close(); });

async function invoke(tenant, method, suffix = "", body, { key, subject } = {}) {
  const route = router.stack.find(layer => layer.route?.path === "/pilot/readiness" + suffix && layer.route.methods[method]).route;
  const token = jwt.sign({ tenant_id: tenant, purpose: "verified_business" },
    env.JWT_SECRET, { issuer: "alphine-ai", audience: "aca-business", subject: subject ?? (tenant === 7 ? "seven@example.test" : "nine@example.test") });
  const req = { body, ip: "127.0.0." + tenant, headers: { authorization: "Bearer " + token, "x-api-key": key } };
  const res = { code: 200, set() {}, status(code) { this.code = code; return this; },
    json(body) { this.body = JSON.parse(JSON.stringify(body)); return this; } };
  let index = 0;
  async function run() {
    let next;
    await route.stack[index++].handle(req, res, () => { next = run(); });
    await next;
  }
  await run();
  return res;
}
const propose = (tenant, value, expectedRevision = 0) =>
  invoke(tenant, "post", "", { expectedRevision, requirements: value });
const ownerVerify = (tenant, proposal, key = env.PROVISION_API_KEY) =>
  invoke(tenant, "post", "/verify", { revision: proposal.revision, requirementsDigest: proposal.requirementsDigest,
    approvalRef: "fixture/verification" }, { key });

test("ACA036 rejects missing prerequisites, mismatched membership and cross-tenant knowledge", async () => {
  assert.equal((await invoke(7, "get")).code, 503);
  env.ACA_PILOT_READINESS_ENABLED = "true";
  assert.equal((await invoke(7, "get", "", undefined, { subject: "nine@example.test" })).code, 401);
  assert.equal((await invoke(7, "get")).body.status, "missing");
  assert.deepEqual((await invoke(7, "get", "/knowledge")).body.entryIds, ["7"]);
  assert.deepEqual((await invoke(9, "get", "/knowledge")).body.entryIds, ["9"]);
  const missing = requirements(7);
  delete missing.escalationPolicyRef;
  assert.equal((await propose(7, missing)).body.error, "invalid_requirements");
  assert.equal((await propose(7, { ...requirements(7), knowledgeEntryIds: ["9"] })).body.error, "knowledge_unavailable");
  assert.equal((await propose(7, { ...requirements(7), tenantId: 9 })).body.error, "invalid_requirements");
  assert.equal((await propose(7, { ...requirements(7), language: "en_ca" })).body.error, "invalid_requirements");
  assert.equal((await invoke(7, "get")).body.revision, 0);
});

test("ACA037 validates workflow fields and binds owner verification to one immutable revision", async () => {
  env.ACA_PILOT_READINESS_ENABLED = "true";
  const value = requirements(9);
  assert.equal((await propose(9, { ...value, workflow: { id: "missing", version: 1 } })).body.error, "invalid_workflow");
  assert.equal((await propose(9, { ...value, requiredFields: { capture_request: ["date"] } })).body.error, "invalid_workflow");
  const first = (await propose(9, value)).body;
  assert.equal(first.status, "proposed");
  assert.equal((await invoke(7, "get")).body.status, "missing");
  assert.equal((await ownerVerify(9, first, "wrong-fixture-key")).code, 403);
  assert.equal((await ownerVerify(9, { ...first, requirementsDigest: "a".repeat(64) })).code, 409);
  const checked = await ownerVerify(9, first);
  assert.equal(checked.body.status, "verified");
  assert.equal((await invoke(9, "get")).body.operationalAcceptance, "hold");
  assert.equal((await ownerVerify(9, first)).code, 409);
  await assert.rejects(db.query("UPDATE aca_pilot_revisions SET requirements='{}' WHERE tenant_id=9"), /IMMUTABLE_PILOT_HISTORY/);
  const second = (await propose(9, { ...value, requirements: "Updated fixture requirements." }, 1)).body;
  assert.equal(second.revision, 2);
  assert.notEqual(second.requirementsDigest, first.requirementsDigest);
  assert.equal((await propose(9, value, 1)).code, 409);
  assert.equal((await ownerVerify(9, first)).code, 409);
  assert.equal((await invoke(9, "get")).body.status, "proposed");
});

test("ACA050 validates the booking quote and recovery prerequisites offline", async () => {
  env.ACA_PILOT_READINESS_ENABLED = "true";
  const value = requirements(7);
  assert.equal((await propose(7, { ...value, integration: { operations: ["book"], durableRecovery: true } })).body.error,
    "invalid_integration");
  assert.equal((await propose(7, { ...value, integration: { operations: ["book", "quote"], durableRecovery: false } })).body.error,
    "invalid_integration");
  const first = (await propose(7, value)).body;
  assert.equal(first.status, "proposed");
  env.ACA_PILOT_PROPOSED_SCHEDULING_ENDPOINTS = '{"7":"http://provider-seven.example.test"}';
  assert.equal((await ownerVerify(7, first)).body.error, "provider_mapping_not_prepared");
  env.ACA_PILOT_PROPOSED_SCHEDULING_ENDPOINTS = endpoints;
  assert.equal((await ownerVerify(7, first)).body.error, "recovery_not_prepared");
  await apply("draft_aca_integrated_dispatch_acceptance.sql");
  await apply("draft_aca_rb06_scheduling_execution.sql");
  assert.equal((await ownerVerify(7, first)).body.status, "verified");
  assert.equal((await invoke(7, "get")).body.operationalAcceptance, "hold");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM aca_scheduling_transactions")).rows[0].n, 0);
});

test("ACA050 gates the existing adapter on separate authorization and detects tenant configuration drift", async () => {
  env.ACA_PILOT_READINESS_ENABLED = "true";
  if ((await invoke(7, "get")).body.status === "missing") {
    await apply("draft_aca_integrated_dispatch_acceptance.sql");
    await apply("draft_aca_rb06_scheduling_execution.sql");
    env.ACA_PILOT_PROPOSED_SCHEDULING_ENDPOINTS = endpoints;
    const proposal = (await propose(7, requirements(7))).body;
    assert.equal((await ownerVerify(7, proposal)).body.status, "verified");
  }
  const resolver = createTenantResolver({ query: (...args) => db.query(...args) });
  const context = await resolver({ calledNumber: "+14165550107", callSid: "CA" + "7".repeat(32) });
  assert.equal(context.tenantId, 7);
  const request = prepareSchedulingRequest(context, "book", { date: "2026-12-05", time: "2 pm" });
  const calls = [];
  const options = { env, readinessPool: pool, readinessQuery: (...args) => db.query(...args), fetchImpl: (_url, message) => {
    calls.push(JSON.parse(message.body));
    const { tenantId, operation, idempotencyKey, requestHash } = request;
    return new Response(JSON.stringify({ tenantId, operation, idempotencyKey, requestHash,
      receiptId: "fixture-receipt", status: "available", quoteId: "fixture-quote",
      amount: "1.00", currency: "CAD", expiresAt: Date.now() + 60000 }));
  } };
  const dispatch = () => dispatchSchedulingReceipt(context, request, options);
  assert.equal((await dispatch()).status, "not_configured");
  env.ACA_PILOT_MANAGED_TENANTS = "[]";
  assert.equal((await dispatch()).status, "not_configured");
  env.ACA_PILOT_MANAGED_TENANTS = "[7]";
  const current = (await invoke(7, "get")).body;
  assert.equal(current.status, "verified");
  assert.equal(current.dispatchAuthority, "not_authorized");
  const authorization = { revision: current.revision, verificationDigest: current.verificationDigest,
    authorizationRef: "fixture/separate-owner-authorization" };
  env.ACA_PILOT_CONNECTION_AUTHORIZATIONS = JSON.stringify({ 9: authorization });
  env.ACA_SCHEDULING_RECOVERY_ENABLED = "true";
  assert.equal((await dispatch()).status, "not_configured");
  env.ACA_PILOT_CONNECTION_AUTHORIZATIONS = JSON.stringify({ 7: authorization });
  env.ACA_SCHEDULING_RECOVERY_ENABLED = "false";
  assert.equal((await dispatch()).status, "not_configured");
  env.ACA_SCHEDULING_RECOVERY_ENABLED = "true";
  env.ACA_SCHEDULING_PROVIDER_ENDPOINTS = '{"7":"https://different.example.test/scheduling"}';
  assert.equal((await dispatch()).status, "not_configured");
  assert.equal(calls.length, 0);
  env.ACA_SCHEDULING_PROVIDER_ENDPOINTS = endpoints;
  const result = await dispatch();
  assert.equal(result.status, "available");
  assert.equal(calls.length, 1);
  const booking = prepareSchedulingRequest(context, "book", request.details, result.quote);
  const authorizationConfig = env.ACA_PILOT_CONNECTION_AUTHORIZATIONS;
  delete env.ACA_PILOT_CONNECTION_AUTHORIZATIONS;
  const recovery = createSchedulingRecovery({
    query: (...args) => db.query(...args),
    transact: work => db.transaction(tx => work((...args) => tx.query(...args))),
    providerOptions: options,
  });
  assert.equal((await recovery.submit(context, booking)).status, "not_configured");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM aca_scheduling_transactions")).rows[0].n, 0);
  assert.equal(calls.length, 1);
  env.ACA_PILOT_CONNECTION_AUTHORIZATIONS = authorizationConfig;
  await db.query("UPDATE kb_entries SET answer='Changed fixture answer' WHERE tenant_id=7 AND id=7");
  const changed = (await invoke(7, "get")).body;
  assert.equal(changed.status, "proposed");
  assert.equal(changed.verificationStale, true);
  assert.equal((await dispatch()).status, "not_configured");
  assert.equal(calls.length, 1);
});
