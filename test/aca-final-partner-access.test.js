"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const jwt = require("jsonwebtoken");

test("ACA059 only an active partner with its own role and signing key enters partner routes", async () => {
  const keys = new Map([[7, "fixture-partner-seven"], [9, "fixture-partner-nine"]]);
  const module = { exports: {} };
  const pool = { query: async (sql, [id]) => {
    assert.match(sql, /id=\$1 AND status='active'/);
    return { rows: keys.has(id) ? [{ jwt_secret: keys.get(id) }] : [] };
  } };
  vm.runInNewContext(readFileSync(require.resolve("../src/auth/partnerAuth"), "utf8"), {
    module, require: name => name === "jsonwebtoken" ? jwt : pool,
  });
  const token = (role, id = 7, key = keys.get(7), algorithm = "HS256") =>
    jwt.sign({ partner_id: id, role, purpose: "partner_access" }, key, { algorithm, expiresIn: "5m" });
  async function check(authorization, expected) {
    const req = { headers: { authorization } };
    let status;
    const res = {
      set: (key, value) => assert.deepEqual([key, value], ["Cache-Control", "no-store"]),
      status: value => { status = value; return res; },
      json: payload => assert.equal(payload.ok, false),
    };
    await module.exports.partnerAuth(req, res, () => { status = 200; });
    assert.equal(status, expected);
    assert.equal(req.partner_id, expected === 200 ? 7 : undefined);
  }
  await check("Bearer " + token("partner"), 200);
  for (const role of ["staff", "business", "admin"]) await check("Bearer " + token(role), 401);
  await check("Bearer " + token("partner", 9), 401);
  await check("Bearer " + token("partner", 7, keys.get(7), "HS384"), 401);
  await check(token("partner"), 401);
  const inactive = token("partner");
  keys.delete(7);
  await check("Bearer " + inactive, 401);
});
