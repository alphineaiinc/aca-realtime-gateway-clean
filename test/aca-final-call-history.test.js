"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const vm = require("node:vm");
const express = require("express");
const jwt = require("jsonwebtoken");
const { PGlite } = require("@electric-sql/pglite");

test("ACA057 mounted history isolates metered calls, minimizes summaries and fails closed", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE master_tenants(id integer PRIMARY KEY);
    INSERT INTO master_tenants VALUES (7),(9);
    CREATE TABLE voice_workflow_definitions(workflow_id text, version int, PRIMARY KEY(workflow_id,version));
    INSERT INTO voice_workflow_definitions VALUES ('fixture',1);
    CREATE TABLE aca_business_identities(email text PRIMARY KEY,tenant_id int,is_active boolean);
    INSERT INTO aca_business_identities VALUES ('seven@example.test',7,true),('nine@example.test',9,true)`);
  for (const migration of ["006_create_analytics_events.sql", "009_customer_requests.sql"]) {
    await db.exec(readFileSync(require.resolve("../migrations/" + migration), "utf8"));
  }
  const shared = "CA" + "a".repeat(32);
  const meteredOnly = "CA" + "b".repeat(32);
  for (const [tenant, intent] of [[7, "tenant_seven"], [9, "tenant_nine"]]) {
    await db.query(`INSERT INTO aca_customer_requests (tenant_id,call_sid,workflow_id,workflow_version,intent,details)
      VALUES ($1,$2,'fixture',1,$3,'{"private":"fixture detail"}')`, [tenant, shared, intent]);
  }
  for (const [tenant, id, unit] of [[7, shared, "voice_seconds"], [9, shared, "voice_seconds"],
    [7, meteredOnly, "voice_seconds"], [7, shared, "ai_tokens"]]) {
    await db.query(`INSERT INTO analytics_events (tenant_id,event_type,quantity,unit,meta)
      VALUES ($1,'ACA_VERIFIED_USAGE',12,$2,jsonb_build_object('event_id',$3::text))`, [tenant, unit, id]);
  }

  const filename = require.resolve("../src/routes/tenant");
  const realRequire = createRequire(filename);
  const module = { exports: {} };
  const secret = "synthetic-call-history-test-only";
  vm.runInNewContext(readFileSync(filename, "utf8"), {
    module, exports: module.exports, console, Buffer,
    process: { env: { JWT_SECRET: secret } },
    require: name => name === "../db/pool" ? { query: async (...args) => db.query(...args) } : realRequire(name),
  }, { filename });
  const app = express();
  app.use("/tenant", module.exports);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const token = (tenant, email, purpose = "verified_business") => jwt.sign({
    tenant_id: tenant, sub: email, purpose,
  }, secret, { issuer: "alphine-ai", audience: "aca-business", expiresIn: "5m" });
  const get = (auth, query = "") => fetch("http://127.0.0.1:" + server.address().port + "/tenant/call-history" + query, {
    headers: auth ? { Authorization: "Bearer " + auth } : {},
  });
  const seven = token(7, "seven@example.test");
  const response = await get(seven);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.equal(body.coverage, "metered_calls_only");
  assert.deepEqual(body.calls.map(row => row.requestStatus).sort(), ["no_recorded_request", "request_recorded"]);
  assert.deepEqual(body.calls.map(row => row.intent).filter(Boolean), ["tenant_seven"]);
  assert.doesNotMatch(JSON.stringify(body), /tenant_nine|fixture detail|CA[a-f0-9]{32}/);
  const nine = await get(token(9, "nine@example.test"));
  assert.deepEqual((await nine.json()).calls.map(row => row.intent), ["tenant_nine"]);
  assert.equal((await get(seven, "?tenant_id=9")).status, 400);
  assert.equal((await get(null)).status, 401);
  assert.equal((await get(token(9, "seven@example.test"))).status, 401);
  assert.equal((await get(token(7, "seven@example.test", "staff"))).status, 401);
  await db.exec("UPDATE aca_business_identities SET is_active=false WHERE tenant_id=9");
  assert.equal((await get(token(9, "nine@example.test"))).status, 401);
  await db.exec("DROP TABLE analytics_events");
  const unavailable = await get(seven);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { ok: false, error: "history_unavailable" });
});
