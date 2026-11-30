"use strict";

const assert = require("node:assert/strict");
const { test, before, after } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const jwt = require("jsonwebtoken");
const { PGlite } = require("@electric-sql/pglite");

let db;
before(async () => {
  db = new PGlite();
  await db.exec("CREATE TABLE master_tenants(id integer PRIMARY KEY); INSERT INTO master_tenants VALUES (7),(9)");
  for (const file of ["006_create_analytics_events.sql", "007_secure_voice_routing.sql", "009_customer_requests.sql", "011_verified_business_login.sql"]) {
    await db.exec(fs.readFileSync(path.join(__dirname, "../migrations", file), "utf8"));
  }
  await db.exec(`INSERT INTO aca_business_identities(email,tenant_id,verified_at,is_active)
      VALUES ('seven@example.test',7,NOW(),true),('nine@example.test',9,NOW(),true);
    INSERT INTO voice_workflow_definitions VALUES ('fixture',1,'{}',true);
    INSERT INTO tenant_workflow_configs VALUES (7,'fixture',1,true),(9,'fixture',1,true);
    INSERT INTO analytics_events (tenant_id,event_type,quantity,unit,created_at) VALUES
      (7,'ACA_VERIFIED_USAGE',61,'voice_seconds','2026-11-01'),
      (7,'ACA_VERIFIED_USAGE',301,'ai_tokens','2026-11-30 23:59:59'),
      (7,'ACA_VERIFIED_USAGE',999,'voice_seconds','2026-12-01'),
      (7,'untrusted',999,'ai_tokens','2026-11-04'),
      (9,'ACA_VERIFIED_USAGE',450,'voice_seconds','2026-11-12')`);
});
after(async () => { await db?.close(); });

const env = { JWT_SECRET: "fixture-only-business-signing-material", DEMO_JWT_SECRET: "fixture-only-demo-signing-material",
  ALLOWED_ORIGINS: "https://synthetic.example.test" };
const pass = () => (_req, _res, next) => next();
function routeModule(name, settings, mocks = {}, allowedImports) {
  const filename = path.join(__dirname, "../src/routes", name + ".js");
  const actual = createRequire(filename);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module, exports: module.exports, process: { env: settings },
    require: key => {
      if (allowedImports) assert.ok(allowedImports.has(key), "unexpected demo import: " + key);
      return Object.hasOwn(mocks, key) ? mocks[key] : actual(key);
    },
  }, { filename });
  return module.exports;
}

function business(tenant, subject = tenant === 7 ? "seven@example.test" : "nine@example.test") {
  return "Bearer " + jwt.sign({ tenant_id: tenant, purpose: "verified_business" }, env.JWT_SECRET,
    { subject, issuer: "alphine-ai", audience: "aca-business" });
}

async function invoke(router, method, pathname, { authorization, origin, body = {}, query = {} } = {}) {
  const route = router.stack.find(layer => layer.route?.path === pathname && layer.route.methods[method]).route;
  const req = { headers: { authorization, origin }, body, query, ip: "127.0.0.1" };
  const res = { code: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.code = code; return this; }, json(value) { this.body = JSON.parse(JSON.stringify(value)); return this; } };
  let index = 0;
  async function run() {
    let next;
    await route.stack[index++].handle(req, res, () => { next = run(); });
    await next;
  }
  await run();
  return res;
}

test("ACA077/078 reads verified tenant usage, exact costs and separately approved or proposed terms without enabling billing", async () => {
  const terms = {
    7: { "2026-11": { costs: { voiceSecondMicros: "123", aiTokenMicros: "4" },
      subscription: { monthlyCents: "999", status: "proposed" } } },
    9: { "2026-11": { costs: { voiceSecondMicros: "2", aiTokenMicros: "10" },
      subscription: { monthlyCents: "1234", status: "owner_approved", approvalRef: "fixture-approval-9" } } },
  };
  const settings = { ...env, ACA_COMMERCIAL_TERMS_JSON: JSON.stringify(terms) };
  const sql = [];
  const router = routeModule("billing", settings, {
    "../db/pool": { query: (text, values) => { sql.push(text); return db.query(text, values); } },
    "../middleware/postgresRateLimit": { createPostgresRateLimiter: pass },
  });
  const read = (authorization, query = { month: "2026-11" }) =>
    invoke(router, "get", "/commercial-readiness", { authorization, query });
  assert.equal((await read(business(7))).code, 503);
  settings.ACA_COMMERCIAL_READINESS_ENABLED = "true";
  assert.equal((await read(business(9, "seven@example.test"))).code, 401);
  assert.equal((await read(business(7), { month: "2026-13" })).code, 400);
  const seven = await read(business(7), { month: "2026-11", tenant_id: "9" });
  assert.equal(seven.code, 200);
  assert.deepEqual(seven.body.summary.operatingCosts.lines, [
    { unit: "voice_seconds", quantity: "61", unitRateMicros: "123", subtotalMicros: "7503" },
    { unit: "ai_tokens", quantity: "301", unitRateMicros: "4", subtotalMicros: "1204" },
  ]);
  assert.equal(seven.body.summary.operatingCosts.totalMicros, "8707");
  assert.deepEqual(seven.body.summary.subscription, { monthlyCents: "999", status: "proposed" });
  const nine = await read(business(9));
  assert.equal(nine.body.summary.operatingCosts.totalMicros, "900");
  assert.equal(nine.body.summary.subscription.status, "approval_unverified");
  assert.equal(nine.body.summary.subscription.approvalRef, "fixture-approval-9");
  delete terms[9]["2026-11"].subscription.approvalRef;
  settings.ACA_COMMERCIAL_TERMS_JSON = JSON.stringify(terms);
  assert.equal((await read(business(9))).code, 503);
  assert.equal((await invoke(router, "post", "/generate", { authorization: business(7) })).code, 503);
  assert.equal((await invoke(router, "post", "/pay", { authorization: business(7) })).code, 410);
  assert.ok(sql.every(statement => /^SELECT/.test(statement)));
  await db.exec("INSERT INTO analytics_events (tenant_id,event_type,quantity,unit,created_at) " +
    "VALUES (7,'ACA_VERIFIED_USAGE',0.001,'voice_seconds','2026-11-25')");
  assert.equal((await read(business(7))).code, 503);
});

test("ACA082 requires a separately signed synthetic token and runs a fixture without tenant or provider access", async () => {
  const settings = { ...env };
  const safeImports = new Set(["express", "jsonwebtoken", "node:crypto", "../voice/workflowDefinitionCatalog",
    "../voice/workflowStateEngine", "../marketplace/publicTools", "../brain/utils/rateLimiters"]);
  const router = routeModule("demo", settings, {
    "../brain/utils/rateLimiters": { rateLimitIP: pass },
    "../voice/workflowDefinitionCatalog": require("../src/voice/workflowDefinitionCatalog"),
    "../voice/workflowStateEngine": require("../src/voice/workflowStateEngine"),
    "../marketplace/publicTools": require("../src/marketplace/publicTools"),
  }, safeImports);
  const origin = env.ALLOWED_ORIGINS;
  const mint = (options = { origin }) => invoke(router, "post", "/synthetic/token", options);
  const run = (authorization, body) => invoke(router, "post", "/synthetic/scenario", { origin, authorization, body });
  assert.equal((await mint()).code, 404);
  settings.ACA_SYNTHETIC_DEMO_ENABLED = "true";
  assert.equal((await mint({ origin: "https://other.example.test" })).code, 403);
  const { token } = (await mint()).body;
  assert.throws(() => jwt.verify(token, env.DEMO_JWT_SECRET), /invalid signature/);
  assert.throws(() => jwt.verify(token, env.JWT_SECRET), /invalid signature/);
  assert.equal(jwt.decode(token).tenant_id, undefined);
  const legacy = await invoke(router, "post", "/token", { origin });
  assert.equal((await run("Bearer " + legacy.body.token)).code, 401);
  assert.equal((await run("Bearer " + token, { tenant_id: 7 })).code, 400);
  const demo = (await run("Bearer " + token)).body;
  assert.equal(demo.synthetic, true);
  assert.equal(demo.steps[0].stage, "onboarding_preview");
  assert.equal(demo.steps[1].stage, "ready_for_confirmation");
  assert.deepEqual(demo.steps.at(-1), { stage: "request_preview", persisted: false, notificationSent: false, bookingConfirmed: false });
  assert.equal((await db.query("SELECT count(*)::integer AS n FROM aca_customer_requests")).rows[0].n, 0);
});

test("ACA083 persists authorized support once in the existing tenant request and staff outbox", async () => {
  const settings = { ...env };
  const router = routeModule("tenant", settings, { "../db/pool": db, "../security/ingressLimit": { ingressLimit: pass } });
  const requestId = "12345678-1234-4abc-8abc-123456789abc";
  const submit = (authorization, body = { requestId, message: "Fixture help request" }) =>
    invoke(router, "post", "/requests/support", { authorization, body });
  assert.equal((await submit(business(7))).code, 503);
  settings.ACA_SUPPORT_REQUESTS_ENABLED = "true";
  assert.equal((await submit(business(9, "seven@example.test"))).code, 401);
  assert.equal((await submit(business(7), { requestId, message: "Fixture", tenant_id: 9 })).code, 400);
  const first = await submit(business(7));
  assert.equal(first.code, 202);
  assert.equal((await submit(business(7))).body.id, first.body.id);
  assert.equal((await submit(business(7), { requestId, message: "Changed payload" })).code, 409);
  assert.equal((await submit(business(9))).code, 202);
  const view = await invoke(router, "get", "/requests", { authorization: business(7) });
  assert.deepEqual(view.body.requests.map(({ id, intent, details }) => ({ id, intent, details })),
    [{ id: first.body.id, intent: "customer_support", details: null }]);
  const { rows } = await db.query("SELECT tenant_id,delivered_at FROM aca_request_outbox ORDER BY tenant_id");
  assert.deepEqual(rows, [{ tenant_id: 7, delivered_at: null }, { tenant_id: 9, delivered_at: null }]);
});
