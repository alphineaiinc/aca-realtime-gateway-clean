"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { test } = require("node:test");
const express = require("express");
const { Pool } = require("pg");
const { createPostgresRateLimiter } = require("../src/middleware/postgresRateLimit");

test("a shared database budget returns a bounded 503 during maintenance contention and resumes after release", async () => {
  const bin = process.env.ACA_MISSION100_PG_BIN;
  assert.ok(bin, "Provide the PostgreSQL bin directory for this private local fixture");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aca-batch001-ingress-"));
  const data = path.join(directory, "data");
  const run = (name, args) => execFileSync(path.join(bin, name), args, { stdio: "pipe", encoding: "utf8" });
  let started = false;
  let pool;
  let lock;
  let pending;
  let server;
  let admitted = 0;
  try {
    run("initdb", ["-D", data, "-U", "fixture_admin", "--auth=trust", "--no-locale"]);
    run("pg_ctl", ["-D", data, "-l", path.join(directory, "postgres.log"), "-o",
      "-c listen_addresses='' -p 5432 -k " + directory, "-w", "start"]);
    started = true;
    pool = new Pool({ host: directory, port: 5432, user: "fixture_admin", database: "postgres",
      application_name: "aca-batch001-ingress", ssl: false });
    const version = (await pool.query("SHOW server_version")).rows[0].server_version;
    assert.match(version, /^17\./);
    console.log("Native fixture: Node.js " + process.version + ", PostgreSQL " + version);
    await pool.query(fs.readFileSync(path.resolve(__dirname, "../migrations/draft_aca_rate_limit_buckets.sql"), "utf8"));

    const app = express();
    app.use((req, _res, next) => { req.tenant_id = 41; next(); });
    app.get("/fixture", createPostgresRateLimiter({ pool, scope: "batch001-ingress" }), (_req, res) => {
      admitted++;
      res.sendStatus(204);
    });
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port + "/fixture";
    lock = await pool.connect();
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE aca_rate_limit_buckets IN SHARE MODE");
    pending = fetch(url, { signal: AbortSignal.timeout(12_000) });

    let observedLock = false;
    for (let sample = 0; sample < 50 && !observedLock; sample++) {
      observedLock = Boolean((await pool.query(`SELECT 1 FROM pg_stat_activity
        WHERE application_name='aca-batch001-ingress' AND wait_event_type='Lock'
          AND query ILIKE 'INSERT INTO aca_rate_limit_buckets%'`)).rowCount);
      if (!observedLock) await delay(20);
    }
    assert.ok(observedLock, "the genuine PostgreSQL budget statement is waiting on the maintenance lock");

    const observed = await Promise.race([pending, delay(5500, "still waiting", { ref: false })]);
    assert.notEqual(observed, "still waiting", "the request must respond while the maintenance lock is still held");
    assert.equal(observed.status, 503);
    assert.deepEqual(await observed.json(), { ok: false, error: "Rate limit service unavailable" });
    assert.equal(admitted, 0);
    await lock.query("ROLLBACK");
    lock.release();
    lock = undefined;

    assert.equal((await fetch(url, { signal: AbortSignal.timeout(8000) })).status, 204);
    assert.equal(admitted, 1);
  } finally {
    if (lock) {
      try { await lock.query("ROLLBACK"); } finally { lock.release(); }
    }
    await pending?.catch(() => {});
    if (server) await new Promise(resolve => server.close(resolve));
    await pool?.end();
    if (started) run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
