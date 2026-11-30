"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const vm = require("node:vm");
const express = require("express");
const jwt = require("jsonwebtoken");

test("CRD06 the index dashboard mount protects backing endpoints before public static routes", async t => {
  const filename = require.resolve("../index");
  const index = readFileSync(filename, "utf8");
  const mount = index.match(/^app\.use\("\/dashboard", require\("\.\/src\/routes\/dashboard"\)\);$/m);
  assert.ok(mount);
  assert.ok(mount.index < index.indexOf("app.use(express.static(staticDir))"));
  const app = express();
  vm.runInNewContext(mount[0], { app, require: createRequire(filename) });
  app.use(require("../src/security/privateStaticGuard"));
  app.use(express.static("public"));

  const key = "synthetic-admin-test-only";
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = key;
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const token = (claims = {}, opts = {}) => jwt.sign({
    role: "admin", purpose: "platform_admin", ...claims,
  }, key, { issuer: "alphine-ai", audience: "aca-admin", subject: "synthetic", expiresIn: 60, ...opts });

  const get = (path, credential) => fetch("http://127.0.0.1:" + server.address().port + path, {
    headers: credential ? { authorization: "Bearer " + credential } : {},
  });
  for (const path of ["/dashboard", "/dashboard/index.html", "/dashboard/data", "/dashboard/brain-status"]) {
    const denied = await get(path);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get("cache-control"), "no-store");
  }
  assert.equal((await get("/dashboard/data", token({ role: "staff" }))).status, 403);
  assert.equal((await get("/dashboard/data", token({ purpose: "verified_business" }, { audience: "aca-business" }))).status, 401);
  const entries = await get("/dashboard/data", token());
  assert.equal(entries.status, 200);
  assert.deepEqual(await entries.json(), { entries: [], rawLogsAvailable: false });
  const diagnostics = await get("/dashboard/brain-status", token());
  assert.equal(diagnostics.status, 503);
  assert.equal(diagnostics.headers.get("cache-control"), "no-store");
  assert.deepEqual(await diagnostics.json(), { ok: false, error: "diagnostics_unavailable" });
  const page = await get("/dashboard", token());
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(await page.text(), /ACA Confidence Dashboard/);
  assert.equal((await get("/d%61shboard/index.html")).status, 404);
  assert.equal((await get("/dashboard/business.html")).status, 200);
});
