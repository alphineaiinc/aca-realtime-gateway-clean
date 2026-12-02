"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const WebSocket = require("ws");
const twilio = require("twilio");
const { buildWorkflowDefinition } = require("../src/voice/workflowDefinitionCatalog");

const enabled = process.env.ACA_FINAL_STARTUP_FIXTURE === "1";
const secret = "synthetic-startup-fixture-key-only-2026";
const origin = "https://approved.example.test";
const twilioFixture = { TWILIO_AUTH_TOKEN: "synthetic-test-voice-only", TWILIO_ACCOUNT_SID: "AC" + "a".repeat(32),
  TWILIO_VOICE_WEBHOOK_URL: "https://voice.example.test/twilio/voice", TWILIO_STREAM_URL: "wss://voice.example.test/ws/twilio-stream" };
const stripePlaceholders = { STRIPE_SECRET_KEY: "sk_test_synthetic_startup", STRIPE_WEBHOOK_SECRET: "whsec_synthetic_startup" };

test("exact index.js startup, mounted boundaries and offline rollback", { skip: !enabled }, async t => {
  const control = new Pool({ connectionString: "postgres://aca_fixture_operator@127.0.0.1:55434/postgres" });
  const db = "aca_startup_fixture_" + randomBytes(6).toString("hex");
  try { await control.query("CREATE DATABASE " + db); }
  finally { await control.end(); }
  const main = "postgres://aca_fixture_operator@127.0.0.1:55434/" + db + "?sslmode=disable&application_name=primary";
  const knowledge = "postgres://aca_fixture_operator@127.0.0.1:55434/" + db + "?sslmode=require&application_name=knowledge";
  const pool = new Pool({ connectionString: main });
  t.after(() => pool.end());
  const apply = file => pool.query(readFileSync(resolve("migrations", file), "utf8"));
  await pool.query(`CREATE TABLE public.master_tenants
    (id integer PRIMARY KEY,business_name text,preferred_lang text,region text);
    INSERT INTO public.master_tenants VALUES (7,'Fixture Seven','en-US','CA'),(8,'Fixture Eight','en-US','CA');`);
  for (const file of [
    "006_create_analytics_events.sql", "007_secure_voice_routing.sql", "008_voice_webhook_retries.sql", "009_customer_requests.sql",
    "011_verified_business_login.sql", "016_billable_usage_keys.sql", "draft_aca_rate_limit_buckets.sql",
  ]) await apply(file);
  await pool.query(`INSERT INTO public.aca_business_identities VALUES
    ('seven@example.test',7,NOW(),true),('eight@example.test',8,NOW(),true);
    INSERT INTO public.analytics_events(tenant_id,event_type,quantity,unit,meta) VALUES
    (7,'ACA_VERIFIED_USAGE',12,'voice_seconds','{"event_id":"CA00000000000000000000000000000007"}'),
    (8,'ACA_VERIFIED_USAGE',34,'voice_seconds','{"event_id":"CA00000000000000000000000000000008"}');`);

  const workflow = buildWorkflowDefinition("retail_callback_and_general_service");
  await pool.query("INSERT INTO public.voice_workflow_definitions VALUES ($1,1,$2,true)",
    [workflow.cluster_id, JSON.stringify(workflow)]);
  await pool.query("INSERT INTO public.tenant_workflow_configs VALUES (7,$1,1,true)", [workflow.cluster_id]);
  await pool.query("INSERT INTO public.tenant_phone_numbers VALUES ('+14165550107',7,true)");

  function launch(overrides = {}, directory = process.cwd()) {
    const child = fork(resolve(directory, "index.js"), [], {
      cwd: directory, execArgv: ["--require", resolve("test/fixtures/aca-final-offline-preload.cjs")],
      env: { PORT: "0", NODE_ENV: "production", DATABASE_URL: main, KB_DB_URL: knowledge,
        OPENAI_API_KEY: "synthetic-startup-only", JWT_SECRET: secret, ALLOWED_ORIGINS: origin, ...overrides },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    const messages = [];
    let logs = "";
    child.on("message", message => messages.push(message));
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { logs += chunk; });
    const exited = once(child, "exit");
    const ready = new Promise((yes, no) => {
      const timeout = setTimeout(() => no(Error("startup deadline exceeded")), 10000);
      child.on("message", message => {
        if (message.port) { clearTimeout(timeout); yes("http://127.0.0.1:" + message.port); }
      });
      child.once("exit", code => { clearTimeout(timeout); no(Error("startup exited with code " + code)); });
    });
    ready.catch(() => {});
    async function stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      const kill = setTimeout(() => child.kill("SIGKILL"), 12000);
      try { return await exited; } finally { clearTimeout(kill); }
    }
    return { ready, exited, stop, messages, logs: () => logs };
  }

  const business = jwt.sign({ tenant_id: 7, purpose: "verified_business" }, secret,
    { algorithm: "HS256", issuer: "alphine-ai", audience: "aca-business", subject: "seven@example.test", expiresIn: 60 });
  const admin = jwt.sign({ role: "admin", purpose: "platform_admin" }, secret,
    { algorithm: "HS256", issuer: "alphine-ai", audience: "aca-admin", subject: "fixture", expiresIn: 60 });
  const auth = token => ({ authorization: "Bearer " + token });

  await t.test("inactive Stripe releases boot without Stripe secrets, enabled gateway fails closed", async () => {
    const dormant = launch();
    try {
      const base = await dormant.ready;
      const result = await fetch(base + "/api/stripe/webhook", { method: "POST" });
      assert.equal(result.status, 503);
      assert.deepEqual(await result.json(), { received: false });
    } finally { await dormant.stop(); }
    const active = launch({ ACA_STRIPE_WEBHOOK_ENABLED: "true" });
    try {
      assert.deepEqual(await active.exited, [1, null]);
      assert.doesNotMatch(active.logs(), new RegExp(secret));
    } finally { await active.stop(); }
  });

  await t.test("startup does not depend on language registry or provider egress", async () => {
    const running = launch(stripePlaceholders);
    try {
      const base = await running.ready;
      assert.equal((await fetch(base + "/health")).status, 200);
      assert.equal(running.messages.filter(message => message.providerAttempt).length, 0);
    } finally { await running.stop(); }
  });

  await t.test("production origin policy applies to mounted application routes", async () => {
    const running = launch({ ...stripePlaceholders, ACA_FIXTURE_MOCK_LEGACY_REGISTRY: "true" });
    try {
      const base = await running.ready;
      const denied = await fetch(base + "/health", { headers: { origin: "https://unapproved.example.test" } });
      const health = await fetch(base + "/health", { headers: { origin } });
      assert.equal(denied.status, 403);
      assert.equal(health.status, 200);
      assert.match(health.headers.get("content-security-policy"), /frame-ancestors 'none'/);
      assert.equal(health.headers.get("access-control-allow-origin"), origin);
    } finally { await running.stop(); }
  });

  await t.test("booted knowledge database pool enforces strict TLS and loopback primary stays usable", async () => {
    const running = launch(stripePlaceholders);
    try {
      await running.ready;
      const knowledgePools = running.messages.filter(message => message.pool === "knowledge");
      assert.deepEqual(knowledgePools, [{ pool: "knowledge", tls: true, plaintext: false }]);
      assert.ok(running.messages.filter(message => message.pool === "primary").every(message => message.plaintext));
    } finally { await running.stop(); }
  });

  await t.test("mounted tenant, admin, Twilio, websocket and inactive financial paths respect isolation", async () => {
    const running = launch(stripePlaceholders);
    try {
      const base = await running.ready;
      const get = (url, token) => fetch(base + url, { headers: token ? auth(token) : {} });
      const post = (url, token, body) => fetch(base + url, { method: "POST",
        headers: { ...(token ? auth(token) : {}), "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
      assert.equal((await get("/tenant/call-history")).status, 401);
      const history = await get("/tenant/call-history", business);
      assert.equal(history.status, 200);
      assert.match(history.headers.get("cache-control"), /no-store/);
      const metered = await history.json();
      assert.equal(metered.calls.length, 1);
      assert.equal(Number(metered.calls[0].voiceSeconds), 12);
      assert.equal((await get("/tenant/call-history?tenant_id=8", business)).status, 400);
      assert.equal((await get("/dashboard/data", business)).status, 401);
      assert.deepEqual(await (await get("/dashboard/data", admin)).json(), { entries: [], rawLogsAvailable: false });
      assert.equal((await get("/dashboard/brain-status", admin)).status, 503);
      assert.equal((await get("/d%61shboard/index.html")).status, 404);
      assert.equal((await get("/invoices/fixture.pdf")).status, 404);
      assert.equal((await post("/api/billing/pay", business)).status, 410);
      assert.equal((await post("/api/partner/payout", admin)).status, 503);
      assert.equal((await post("/partner/register", business)).status, 503);
      const twilio = await fetch(base + "/twilio/status", { method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" }, body: "CallStatus=completed" });
      assert.ok([403, 503].includes(twilio.status));
      const ws = new WebSocket(base.replace("http:", "ws:") + "/ws/chat");
      try {
        await once(ws, "open");
        const response = once(ws, "message");
        ws.send("invalid json");
        assert.match(String((await response)[0]), /Invalid JSON message/);
      } finally { ws.close(); }
      assert.equal(running.messages.filter(message => message.providerAttempt).length, 0);
      assert.doesNotMatch(running.logs(), new RegExp(secret));
      assert.deepEqual(await running.stop(), [0, null]);
    } finally { await running.stop(); }
  });

  await t.test("signed synthetic Twilio call reaches its mounted routing boundary and issues one reusable pending grant", async () => {
    const running = launch(twilioFixture);
    try {
      const base = await running.ready;
      const body = { AccountSid: twilioFixture.TWILIO_ACCOUNT_SID, CallSid: "CA" + "b".repeat(32), To: "+14165550107" };
      const signed = twilio.getExpectedTwilioSignature(twilioFixture.TWILIO_AUTH_TOKEN, twilioFixture.TWILIO_VOICE_WEBHOOK_URL, body);
      const postVoice = signature => fetch(base + "/twilio/voice", { method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signature },
        body: new URLSearchParams(body) });
      assert.equal((await postVoice("invalid-synthetic-signature")).status, 403);
      const first = await postVoice(signed);
      assert.equal(first.status, 200);
      const xml = await first.text();
      assert.match(xml, /<Stream[^>]+ws\/twilio-stream/);
      assert.equal(await (await postVoice(signed)).text(), xml);
      const { rows } = await pool.query("SELECT tenant_id,consumed_at FROM public.voice_stream_grants WHERE call_sid=$1", [body.CallSid]);
      assert.deepEqual(rows, [{ tenant_id: 7, consumed_at: null }]);
      assert.equal(running.messages.filter(message => message.providerAttempt).length, 0);
      assert.doesNotMatch(running.logs(), /synthetic-test-voice-only|routingToken/);
    } finally { assert.deepEqual(await running.stop(), [0, null]); }
  });

  await t.test("mounted synthetic media consumes one grant, meters one tenant and rejects replay", async () => {
    const running = launch({ ...twilioFixture, ACA_FIXTURE_SYNTHETIC_MEDIA: "1", ACA_USAGE_METERING_ENABLED: "true" });
    const sockets = [];
    try {
      const base = await running.ready;
      const { TWILIO_AUTH_TOKEN, TWILIO_VOICE_WEBHOOK_URL, TWILIO_ACCOUNT_SID } = twilioFixture;
      const body = { AccountSid: TWILIO_ACCOUNT_SID, CallSid: "CA" + "c".repeat(32), To: "+14165550107" };
      const signed = twilio.getExpectedTwilioSignature(TWILIO_AUTH_TOKEN, TWILIO_VOICE_WEBHOOK_URL, body);
      const postVoice = () => fetch(base + "/twilio/voice", { method: "POST",
        headers: { "x-twilio-signature": signed }, body: new URLSearchParams(body) });
      const response = await postVoice();
      assert.equal(response.status, 200);
      const routingToken = (await response.text()).match(/name="routingToken" value="([A-Za-z0-9_-]{43})"/)?.[1];
      assert.ok(routingToken, "expected a synthetic stream grant");
      const streamSid = "MZ" + "d".repeat(32);
      const start = { event: "start", streamSid, start: { streamSid, callSid: body.CallSid,
        accountSid: body.AccountSid, mediaFormat: { encoding: "audio/x-mulaw", sampleRate: 8000, channels: 1 },
        customParameters: { routingToken } } };
      async function socket() {
        const ws = new WebSocket(base.replace("http:", "ws:") + "/ws/twilio-stream");
        sockets.push(ws);
        await once(ws, "open");
        return ws;
      }
      async function until(check) {
        for (let tries = 0; tries < 100; tries++) {
          const result = await check();
          if (result) return result;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        assert.fail("expected local stream observation");
      }
      const ws = await socket();
      ws.send(JSON.stringify({ event: "connected" }));
      ws.send(JSON.stringify(start));
      ws.send(JSON.stringify({ event: "media", streamSid, media: { payload: Buffer.alloc(160, 0xff).toString("base64") } }));
      await until(() => running.messages.some(message => message.fixtureAudio === true));
      const stopped = once(ws, "close");
      ws.send(JSON.stringify({ event: "stop", streamSid }));
      assert.equal((await stopped)[0], 1000);
      await until(() => running.messages.some(message => message.fixtureTranscriberClosed));
      const recorded = await until(async () => {
        const { rows } = await pool.query("SELECT tenant_id, quantity FROM public.analytics_events WHERE meta->>'event_id'=$1", [body.CallSid]);
        return rows.length && rows;
      });
      assert.deepEqual(recorded.map(row => [row.tenant_id, Number(row.quantity)]), [[7, 1]]);
      const retry = await postVoice();
      assert.equal(retry.status, 200);
      assert.doesNotMatch(await retry.text(), /<Stream/);
      const replay = await socket();
      const rejected = once(replay, "close");
      replay.send(JSON.stringify(start));
      assert.equal((await rejected)[0], 1008);
      assert.equal(running.messages.filter(message => message.fixtureAudio === true).length, 1);
      assert.equal(running.messages.filter(message => message.providerAttempt).length, 0);
      assert.ok(!running.logs().includes(routingToken), "stream grant appeared in logs");
    } finally {
      for (const ws of sockets) ws.terminate();
      assert.deepEqual(await running.stop(), [0, null]);
    }
  });

  await t.test("existing native migration rollback and reapply preserve tenant, metering and auth rows", async () => {
    await pool.query("UPDATE public.voice_stream_grants SET consumed_at=NOW() WHERE consumed_at IS NULL");
    await apply("rollback/008_voice_webhook_retries.sql");
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM public.aca_business_identities")).rows[0].count, 2);
    await apply("008_voice_webhook_retries.sql");
    const previous = process.env.ACA_FINAL_ROLLBACK_TREE;
    if (!previous) throw Error("isolated rollback archive required");
    const rollback = launch({ ...stripePlaceholders, ACA_FIXTURE_MOCK_LEGACY_REGISTRY: "true" }, previous);
    try {
      const base = await rollback.ready;
      assert.equal((await fetch(base + "/health")).status, 200);
      assert.equal((await fetch(base + "/tenant/call-history", { headers: auth(business) })).status, 200);
      assert.equal((await fetch(base + "/api/stripe/webhook", { method: "POST" })).status, 503);
      assert.equal(rollback.messages.filter(message => message.providerAttempt).length, 0);
    } finally { assert.deepEqual(await rollback.stop(), [0, null]); }
  });
});
