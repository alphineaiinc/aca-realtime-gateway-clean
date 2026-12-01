"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { fork } = require("node:child_process");
const { resolve } = require("node:path");
const jwt = require("jsonwebtoken");

test("mounted resilience endpoint uses the tracked aggregate metrics module", {
  skip: process.env.ACA_REPOSITORY_AUDIT_FIXTURE !== "1", timeout: 15000,
}, async () => {
  const secret = "synthetic-audit-fixture-verification-only";
  const child = fork(resolve("index.js"), [], {
    cwd: process.cwd(), execArgv: ["--require", resolve("test/fixtures/aca-repository-import-probe.cjs")],
    env: {
      NODE_ENV: "production", PORT: "0", OPENAI_API_KEY: "synthetic-audit-fixture",
      DATABASE_URL: "postgres://audit_fixture@127.0.0.1/audit_fixture", JWT_SECRET: secret,
      ACA_AUDIT_TRACE_OUTPUT: process.env.ACA_AUDIT_TRACE_OUTPUT || "",
    },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  let attempted = false;
  let deadline;
  const exited = once(child, "exit");
  child.on("message", message => { if (message.providerAttempt) attempted = true; });
  try {
    const port = await new Promise((yes, no) => {
      child.on("message", message => { if (message.port) yes(message.port); });
      child.once("exit", code => no(Error("Audit fixture exited before startup with code " + code)));
      deadline = setTimeout(() => no(Error("Audit fixture startup timed out")), 7000);
    });
    clearTimeout(deadline);
    const base = "http://127.0.0.1:" + port;
    const endpoint = base + "/monitor/resilience";
    assert.equal((await fetch(endpoint)).status, 401);
    const token = jwt.sign({ role: "admin", purpose: "platform_admin" }, secret,
      { algorithm: "HS256", issuer: "alphine-ai", audience: "aca-admin", subject: "synthetic", expiresIn: 60 });
    const response = await fetch(endpoint, { headers: { authorization: "Bearer " + token } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const metrics = await response.text();
    assert.match(metrics, /^aca_http_retry_observations_total \d+$/m);
    assert.match(metrics, /^aca_voice_response_ms_count \d+$/m);
    assert.doesNotMatch(metrics, /synthetic-audit-fixture/);
    assert.equal(attempted, false);
  } finally {
    clearTimeout(deadline);
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 4000);
    try { assert.deepEqual(await exited, [0, null]); }
    finally { clearTimeout(kill); }
  }
});
