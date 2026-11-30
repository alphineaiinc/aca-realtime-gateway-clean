"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const express = require("express");
const jwt = require("jsonwebtoken");

test("legal and payout routes enforce separate mounted authorization boundaries", async t => {
  const globalKey = "synthetic-global-fixture";
  const partnerKey = "synthetic-partner-fixture";
  const saved = { JWT_SECRET: process.env.JWT_SECRET, LEGAL_CURRENT_VERSION: process.env.LEGAL_CURRENT_VERSION };
  Object.assign(process.env, { JWT_SECRET: globalKey, LEGAL_CURRENT_VERSION: "2.0" });
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const poolPath = require.resolve("../src/db/pool");
  const legalPath = require.resolve("../src/brain/utils/legalManager");
  const accepted = [];
  const histories = [];
  require.cache[poolPath] = { exports: { async query(sql, args) {
    if (sql.includes("aca_rate_limit_buckets")) return { rows: [{ hits: 1 }] };
    if (sql.includes("jwt_secret")) return { rows: args[0] === 7 ? [{ jwt_secret: partnerKey }] : [] };
    if (!args) return { rows: [{ partner_id: 7 }, { partner_id: 9 }] };
    assert.match(sql, /WHERE partner_id=\$1/);
    histories.push(args);
    return { rows: [{ partner_id: args[0] }] };
  } } };
  require.cache[legalPath] = { exports: { generatePartnerTermsPDF: async () => { throw new Error("fixture has no PDF"); }, recordAcceptance: async (...args) => accepted.push(args) } };
  t.after(() => { delete require.cache[poolPath]; delete require.cache[legalPath]; });
  const app = express();
  app.use(express.json());
  app.use("/api", require("../src/routes/partnerLegal"));
  app.use("/api", require("../src/routes/partnerPayout"));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");

  const partner = (changes = {}, options = {}, key = partnerKey) => jwt.sign({
    partner_id: 7, role: "partner", purpose: "partner_access", ...changes,
  }, key, { expiresIn: 60, ...options });
  const admin = (changes = {}) => jwt.sign({ role: "admin", purpose: "platform_admin", ...changes }, globalKey,
    { expiresIn: 60, issuer: "alphine-ai", audience: "aca-admin", subject: "fixture-admin" });
  async function request(path, token, body) {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/api/partner/" + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    assert.equal(res.headers.get("cache-control"), "no-store");
    return { status: res.status, body: await res.json() };
  }

  await t.test("partner history and legal acceptance use verified identity, including when overrides are sent", async () => {
    assert.equal((await request("payouts?partner_id=9&tenant_id=12", partner())).body.payouts[0].partner_id, 7);
    assert.deepEqual(histories, [[7]]);
    assert.equal((await request("legal/accept", partner(), { accepted: true, version: "1.0" })).status, 400);
    assert.equal((await request("legal/accept", partner(), { version: "2.0" })).status, 400);
    assert.equal((await request("legal/accept", partner(), { accepted: true, version: "2.0", partner_id: 9 })).status, 200);
    assert.deepEqual(accepted.map(args => args.slice(0, 2)), [[7, "2.0"]]);
  });

  await t.test("partner endpoints deny wrong keys, roles, purposes, algs, inactive and expired tokens", async () => {
    for (const token of [
      "malformed", partner({}, {}, globalKey), partner({ role: "staff" }), partner({ purpose: "verified_business" }),
      partner({ partner_id: 9 }), partner({}, { expiresIn: -1 }), partner({}, { algorithm: "HS384" }),
    ]) {
      assert.equal((await request("legal/accept", token, {})).status, 401);
      assert.equal((await request("payouts", token)).status, 401);
    }
  });

  await t.test("admin-only payout execution remains disabled", async () => {
    assert.deepEqual((await request("payouts", admin())).body.payouts.map(row => row.partner_id), [7, 9]);
    assert.equal((await request("payout", partner(), {})).status, 401);
    assert.equal((await request("payout", admin({ role: "staff" }), {})).status, 403);
    assert.equal((await request("payout", admin({ tenant_id: 17 }), {})).status, 403);
    assert.equal((await request("payout", admin(), {})).status, 503);
  });
});
