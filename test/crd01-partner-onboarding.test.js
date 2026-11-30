"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const express = require("express");
const jwt = require("jsonwebtoken");

test("mounted partner registration fails closed before any partner write", async t => {
  const secret = "synthetic-crd01-verification-key-only";
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  const poolPath = require.resolve("../src/db/pool");
  const lookups = [];
  require.cache[poolPath] = { exports: { query: async (sql, params) => {
    assert.match(sql, /^SELECT tenant_id FROM public\.aca_business_identities/);
    lookups.push(params);
    return { rows: params[0] === "owner@example.test" && params[1] === 17 ? [{ tenant_id: 17 }] : [] };
  } } };
  t.after(() => { delete require.cache[poolPath]; });

  const app = express();
  app.use(express.json());
  app.use("/partner", require("../src/routes/partner"));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");

  const token = (tenantId = 17) => jwt.sign({
    tenant_id: tenantId, purpose: "verified_business",
  }, secret, { subject: "owner@example.test", issuer: "alphine-ai", audience: "aca-business", expiresIn: 60 });

  async function register(authorization, body = {}) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/partner/register", {
      method: "POST",
      headers: { "content-type": "application/json", ...(authorization ? { authorization: "Bearer " + authorization } : {}) },
      body: JSON.stringify(body),
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: await response.json() };
  }

  await t.test("unauthenticated or mismatched tenant claims are denied", async () => {
    assert.equal((await register(undefined, { tenant_id: 17, accepted_terms: true })).status, 401);
    assert.equal((await register(token(23), { tenant_id: 17 })).status, 401);
  });

  await t.test("verified membership, forged ownership and version assertions cannot create a partner", async () => {
    const inputs = [{}, { owner_id: 123, tenant_id: 23, accepted_terms: true, agreement_version: "1.0" },
      { email: " OWNER@example.test " }, { email: "owner@example.test" }];
    for (const result of await Promise.all(inputs.map(body => register(token(), body)))) {
      assert.equal(result.status, 503);
      assert.equal(result.body.error, "partner_onboarding_authority_unavailable");
      assert.equal(result.body.prerequisites.length, 2);
      assert.equal(result.body.token, undefined);
    }
    assert.deepEqual(lookups, [["owner@example.test", 23], ...inputs.map(() => ["owner@example.test", 17])]);
  });

  await t.test("missing, malformed or permissively incomplete policy is denied before identity lookup", async () => {
    const original = fs.readFileSync;
    const mock = t.mock.method(fs, "readFileSync", function (file, ...args) {
      if (!String(file).endsWith("/partnerPolicy.json")) return original(file, ...args);
      throw new Error("synthetic missing policy");
    });
    try {
      const count = lookups.length;
      for (const contents of [undefined, "{", '{"global_mode":true}']) {
        if (contents !== undefined) mock.mock.mockImplementation((file, ...args) =>
          String(file).endsWith("/partnerPolicy.json") ? contents : original(file, ...args));
        const result = await register(token());
        assert.equal(result.status, 503);
        assert.equal(result.body.error, "partner_policy_unavailable");
      }
      assert.equal(lookups.length, count);
    } finally {
      mock.mock.restore();
    }
  });
});
