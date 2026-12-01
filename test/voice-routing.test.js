"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");
const express = require("express");
const twilio = require("twilio");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { createTwilioRouting } = require("../src/voice/twilioRouting");
const { loadClusterSchema, validateWorkflowSchema } = require("../src/voice/clusterSchemaLoader");
const store = require("../src/voice/voiceSessionStore");
const account = `AC${"a".repeat(32)}`;
const call = (n) => `CA${String(n).padStart(32, "0")}`;
const stream = `MZ${"c".repeat(32)}`;
const env = { TWILIO_AUTH_TOKEN: "synthetic-auth-token", TWILIO_ACCOUNT_SID: account,
  TWILIO_VOICE_WEBHOOK_URL: "https://example.test/twilio/voice", TWILIO_STREAM_URL: "wss://example.test/ws/twilio-stream" };
function schema(id = "reusable_intake") {
  return { cluster_id: id, version: 1,
    slot_definitions: { request: { type: "string" } },
    intents: [{ intent: "capture_request", required_slots: ["request"], optional_slots: [], confirmation_slots: ["request"] }],
    intake_profile: { required: ["request"], optional: [], slotQuestions: { request: "What would you like help with?" } } };
}
function fixture() {
  const phones = new Map([
    ["+14165550101", [{ tenant_id: 7, is_active: true, preferred_lang: "fr-CA", region: "CA" }]],
    ["+14165550102", [{ tenant_id: 9, is_active: true, preferred_lang: "en-GB", region: "GB" }]],
  ]);
  const workflows = new Map([7, 9].map((id) => [id, [{ workflow_id: "reusable_intake", workflow_version: 1,
    is_active: true, definition_active: true, schema_json: schema() }]]));
  const grants = new Map();
  const calls = [];
  let now = 0;
  async function query(sql, values) {
    calls.push({ sql, values });
    if (sql.includes("FROM public.tenant_phone_numbers")) return { rows: phones.get(values[0]) || [] };
    if (sql.includes("FROM public.tenant_workflow_configs")) return { rows: workflows.get(values[0]) || [] };
    if (sql.includes("INSERT INTO public.voice_stream_grants")) {
      const existing = [...grants.entries()].find(([, g]) => g.callSid === values[1]);
      if (existing) {
        const [key, g] = existing;
        if (g.used || g.expires <= now || g.accountSid !== values[2] || g.tenant_id !== values[3] || g.called_number !== values[4]) return { rows: [] };
        return { rows: [{ token_hash: key, token_ciphertext: g.ciphertext }] };
      }
      grants.set(values[0], { callSid: values[1], accountSid: values[2], tenant_id: values[3], called_number: values[4], expires: now + 60000, ciphertext: values[5] });
      return { rows: [{ token_hash: values[0], token_ciphertext: values[5] }] };
    }
    if (sql.includes("UPDATE public.voice_stream_grants")) {
      const g = grants.get(values[0]);
      if (!g || g.used || g.expires <= now || g.callSid !== values[1] || g.accountSid !== values[2]) return { rows: [] };
      g.used = true;
      return { rows: [{ tenant_id: g.tenant_id, called_number: g.called_number }] };
    }
    throw new Error("Unexpected DB query");
  }
  const resolve = createTenantResolver({ query });
  return { phones, workflows, grants, calls, resolve, routing: createTwilioRouting({ query, resolve, env }), advance: (n) => { now += n; } };
}
async function issue(f, n = 1, to = "+14165550101") {
  const body = { AccountSid: account, CallSid: call(n), To: to };
  let xml;
  const res = { status(code) { this.code = code; return this; }, type() { return this; }, send(value) { xml = value; return this; } };
  await f.routing.voiceWebhook({ body, headers: { "x-twilio-signature": twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN, env.TWILIO_VOICE_WEBHOOK_URL, body) } }, res);
  assert.equal(res.code, 200, xml);
  const token = xml.match(/name="routingToken" value="([^"]+)"/)[1];
  assert.ok(xml.includes('name="calledNumber" value="+14165550101"') || to !== "+14165550101");
  return { callSid: body.CallSid, accountSid: account, streamSid: stream, customParameters: { routingToken: token } };
}
function isolated(relative, mocks, env = {}, signalApi = AbortSignal) {
  const filename = path.join(__dirname, "..", relative);
  const realRequire = createRequire(filename);
  const req = (name) => Object.hasOwn(mocks, name) ? mocks[name] : realRequire(name);
  req.resolve = realRequire.resolve;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), { require: req, module, exports: module.exports,
    __dirname: path.dirname(filename), console: { log() {}, warn() {}, error() {} },
    process: { env }, Buffer, setTimeout, clearTimeout, Date, Set, Map, AbortController, AbortSignal: signalApi }, { filename });
  return module.exports;
}

test("two tenants resolve independently to an explicit reusable workflow", async () => {
  const f = fixture();
  const a = await f.resolve({ calledNumber: "+14165550101", callSid: call(1), accountSid: account });
  const b = await f.resolve({ calledNumber: "+14165550102", callSid: call(2), accountSid: account });
  assert.equal(a.tenantId, 7); assert.equal(b.tenantId, 9);
  assert.equal(a.languageCode, "fr-CA"); assert.equal(b.languageCode, "en-GB");
  assert.equal(loadClusterSchema(a).cluster_id, "reusable_intake");
  assert.throws(() => loadClusterSchema({ ...a }), /UNVERIFIED/);
  assert.ok(Object.isFrozen(a.schema.intents));
  assert.ok(f.calls.every((q) => !/knowledge|voice_profile|FROM tenants\b/.test(q.sql)));
});
test("missing, unknown, malformed numbers and arbitrary identifiers fail closed", async () => {
  const f = fixture();
  for (const input of [{}, { calledNumber: "+14165559999" }, { calledNumber: "4165550101" },
    { calledNumber: "+14165550101", tenantId: 1 }, { calledNumber: "+14165550101", tenantId: 999 },
    { calledNumber: "+14165550101", businessId: 9 }, { calledNumber: "+14165550101", customParameters: { tenantId: 7 } }]) {
    const result = await f.resolve(input); assert.equal(result.ok, false); assert.equal(result.tenantId, undefined);
  }
});
test("inactive and ambiguous phone mappings reject before workflow access", async () => {
  for (const ambiguous of [false, true]) {
    const f = fixture(); const rows = f.phones.get("+14165550101");
    if (ambiguous) rows.push({ ...rows[0], tenant_id: 9 }); else rows[0].is_active = false;
    assert.equal((await f.resolve({ calledNumber: "+14165550101" })).reason, ambiguous ? "AMBIGUOUS_NUMBER" : "INACTIVE_NUMBER");
    assert.equal(f.calls.length, 1);
  }
});
test("missing, inactive, ambiguous and invalid workflow configurations reject", async () => {
  for (const mode of ["missing", "inactive", "definition", "ambiguous", "invalid", "version"]) {
    const f = fixture(); const rows = f.workflows.get(7);
    if (mode === "missing") rows.length = 0;
    if (mode === "inactive") rows[0].is_active = false;
    if (mode === "definition") rows[0].definition_active = false;
    if (mode === "ambiguous") rows.push({ ...rows[0] });
    if (mode === "invalid") rows[0].schema_json = { required: ["request"] };
    if (mode === "version") rows[0].workflow_version = 2;
    const result = await f.resolve({ calledNumber: "+14165550101" }); assert.equal(result.ok, false, mode);
  }
  assert.throws(() => validateWorkflowSchema(require("../config/clusterIntakeSchemas").medical_clinic));
});
test("database exceptions return non-sensitive failures without fallbacks", async () => {
  const resolve = createTenantResolver({ query: async () => { throw new Error("synthetic sensitive DB detail"); } });
  assert.deepEqual(await resolve({ calledNumber: "+14165550101" }), { ok: false, reason: "ROUTING_UNAVAILABLE" });
});
test("webhook requires the exact public URL signature and configured account", async (t) => {
  const f = fixture(); const app = express();
  app.post("/twilio/voice", express.urlencoded({ extended: false }), f.routing.voiceWebhook);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/twilio/voice`;
  for (const mode of ["missing", "invalid", "altered_body", "wrong_account", "valid", "unknown", "missing_number"]) {
    const body = { AccountSid: account, CallSid: call(50), To: "+14165550101" };
    if (mode === "wrong_account") body.AccountSid = `AC${"b".repeat(32)}`;
    if (mode === "unknown") body.To = "+14165559999";
    if (mode === "missing_number") delete body.To;
    const signature = twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN, env.TWILIO_VOICE_WEBHOOK_URL, body);
    if (mode === "altered_body") body.To = "+14165550102";
    const before = f.calls.length;
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded",
      ...(mode === "missing" ? {} : { "x-twilio-signature": mode === "invalid" ? "bad" : signature }) }, body: new URLSearchParams(body) });
    assert.equal(response.status, mode === "valid" ? 200 : 403, mode);
    if (["missing", "invalid", "altered_body", "wrong_account"].includes(mode)) assert.equal(f.calls.length, before);
  }
});
test("single-use grants bind call/account, expire, and never persist plaintext tokens", async () => {
  const f = fixture(); const start = await issue(f);
  assert.ok([...f.grants.keys()].every((k) => !k.includes(start.customParameters.routingToken)));
  assert.equal(await f.routing.consumeStart({ ...start, callSid: call(99) }), null);
  assert.equal(await f.routing.consumeStart({ ...start, accountSid: `AC${"b".repeat(32)}` }), null);
  const results = await Promise.all([f.routing.consumeStart(start), f.routing.consumeStart(start)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await f.routing.consumeStart(start), null);
  const expired = await issue(f, 2); f.advance(60001);
  assert.equal(await f.routing.consumeStart(expired), null);
  assert.equal(await f.routing.consumeStart({ ...start, customParameters: { tenantId: 7 } }), null);
});
test("mapping revocation or reassignment before stream start cannot switch tenants", async () => {
  for (const mode of ["reassign", "inactive", "workflow"]) {
    const f = fixture(); const start = await issue(f);
    if (mode === "reassign") f.phones.get("+14165550101")[0].tenant_id = 9;
    if (mode === "inactive") f.phones.get("+14165550101")[0].is_active = false;
    if (mode === "workflow") f.workflows.get(7).length = 0;
    assert.equal(await f.routing.consumeStart(start), null);
  }
});
test("trusted context is bound immutably to a session; untrusted creation fails", async () => {
  assert.throws(() => store.createSession(call(99), { tenantId: 1 }), /UNVERIFIED/);
  const f = fixture(); const context = await f.routing.consumeStart(await issue(f, 20));
  const session = store.createSession(context.callSid, { routingContext: context });
  assert.equal(session.tenantId, 7);
  assert.throws(() => { session.tenantId = 9; }, TypeError);
  assert.throws(() => { session.routingContext = { tenantId: 9 }; }, TypeError);
  store.removeSession(context.callSid);
});
test("actual WebSocket path validates routing before session, profile, STT and TTS", async () => {
  const f = fixture(); const effects = []; const starts = [];
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowExtractor": { extractWorkflowTurn: async () => { effects.push("extract"); return {}; } },
    "./workflowReplyComposer": { composeReply: async () => "What would you like help with?" },
  });
  const route = isolated("src/routes/twilio.js", {
    dotenv: { config() {} },
    "../../retriever": { retrieveAnswer: () => { throw new Error("KB must not be reached"); } },
    "../../tts": { synthesizeSpeech: async (_text, language, options) => { effects.push({ tts: options.tenantId, language, region: options.regionCode }); return Buffer.alloc(80); } },
    "../brain/utils/sttGoogle": { createStreamingTranscriber: (options) => { effects.push({ stt: options.languageCode }); starts.push(options); return { destroy() {}, end() {}, writeAudio() {} }; } },
    "../brain/utils/voiceProfileLoader": { getTenantVoiceProfile: async (tenant, language) => { effects.push({ profile: tenant, language }); return { lang_code: language }; } },
    "../voice/twilioRouting": { getRouting: () => f.routing },
    "../voice/sessionController": controller,
  });
  class Socket extends EventEmitter {
    readyState = 1;
    send(_data, done) { done?.(); }
    close() { this.readyState = 3; this.emit("close"); }
    async start(start) { await this.listeners("message")[0](JSON.stringify({ event: "start", start })); }
  }
  const rejected = new Socket(); await route.handleTwilioStream(rejected, {});
  await rejected.start({ callSid: call(70), accountSid: account, streamSid: stream, customParameters: { tenantId: 1 } });
  assert.deepEqual(effects, []); assert.equal(store.getSession(call(70)), undefined);
  for (const [n, to, id, lang] of [[71, "+14165550101", 7, "fr-CA"], [72, "+14165550102", 9, "en-GB"]]) {
    const start = await issue(f, n, to);
    // Forged extra identity fields are ignored in favor of the server-side grant.
    start.customParameters.tenantId = id === 7 ? 9 : 7;
    const ws = new Socket(); await route.handleTwilioStream(ws, {}); await ws.start(start);
    const session = store.getSession(call(n));
    assert.equal(session.tenantId, id); assert.equal(session.routingContext.schema.cluster_id, "reusable_intake");
    assert.ok(effects.some((e) => e.profile === id && e.language === lang));
    assert.ok(effects.some((e) => e.tts === id && e.language === lang));
    assert.ok(effects.some((e) => e.stt === lang));
    const reply = await controller.handleCallerTurn({ callSid: call(n), transcript: "hello", meta: { routingContext: session.routingContext } });
    assert.equal(reply.tenantId, id);
    assert.ok(Object.keys(session.slots).every((key) => Object.hasOwn(session.routingContext.schema.slot_definitions, key)));
    const switched = await controller.handleCallerTurn({ callSid: call(n), transcript: "hello", meta: { tenantId: id === 7 ? 9 : 7 } });
    assert.equal(switched.replyType, "routing_error");
    ws.close(); assert.equal(store.getSession(call(n)), undefined);
  }
});
test("voice profile queries stay tenant-scoped and lang_code supplies legacy alias", async () => {
  const seen = [];
  const loader = isolated("src/brain/utils/voiceProfileLoader.js", { "../../db/pool": {
    query: async (_sql, args) => { seen.push(args); return { rowCount: 1, rows: [{ tenant_id: args[0], lang_code: args[1], language_code: "wrong" }] }; },
  } });
  const a = await loader.getTenantVoiceProfile(7, "fr-CA"); const b = await loader.getTenantVoiceProfile(9, "en-GB");
  assert.deepEqual(seen.map((v) => Array.from(v)), [[7, "fr-CA"], [9, "en-GB"]]);
  assert.equal(a.language_code, "fr-CA"); assert.equal(b.language_code, "en-GB");
});

test("missing signing configuration and grant-store failure cannot admit a call", async () => {
  const f = fixture();
  const body = { AccountSid: account, CallSid: call(80), To: "+14165550101" };
  const req = { body, headers: { "x-twilio-signature": twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN, env.TWILIO_VOICE_WEBHOOK_URL, body) } };
  const res = { status(code) { this.code = code; return this; }, send() { return this; } };
  await createTwilioRouting({ query: async () => { throw new Error("must not query"); }, resolve: f.resolve, env: {} }).voiceWebhook(req, res);
  assert.equal(res.code, 503); assert.equal(f.calls.length, 0);
  const failed = createTwilioRouting({ query: async () => { throw new Error("synthetic store failure"); }, resolve: f.resolve, env });
  await failed.voiceWebhook(req, res); assert.equal(res.code, 503);
  assert.equal(await failed.consumeStart({ callSid: call(80), accountSid: account, streamSid: stream, customParameters: { routingToken: "x".repeat(43) } }), null);
});

async function webhookReply(f, n, to = "+14165550101") {
  const body = { AccountSid: account, CallSid: call(n), To: to };
  const res = { status(code) { this.code = code; return this; }, type() { return this; }, send(xml) { this.xml = xml; return this; } };
  await f.routing.voiceWebhook({ body, headers: { "x-twilio-signature": twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN, env.TWILIO_VOICE_WEBHOOK_URL, body) } }, res);
  return res;
}
test("duplicate and concurrent signed webhook retries recover one pending token", async () => {
  const f = fixture();
  const replies = await Promise.all([webhookReply(f, 100), webhookReply(f, 100), webhookReply(f, 100)]);
  assert.ok(replies.every((r) => r.code === 200 && r.xml === replies[0].xml));
  assert.equal(f.grants.size, 1);
  const beforeInvalid = f.calls.length;
  const invalid = { status(code) { this.code = code; return this; }, send() { return this; } };
  await f.routing.voiceWebhook({ body: { AccountSid: account, CallSid: call(100), To: "+14165550101" }, headers: { "x-twilio-signature": "forged" } }, invalid);
  assert.equal(invalid.code, 403); assert.equal(f.calls.length, beforeInvalid);
  const retry = await webhookReply(f, 100);
  assert.equal(retry.xml, replies[0].xml);
  const token = retry.xml.match(/name="routingToken" value="([^"]+)"/)[1];
  assert.ok([...f.grants.values()].every((g) => !g.ciphertext.includes(token)));
  const start = { callSid: call(100), accountSid: account, streamSid: stream, customParameters: { routingToken: token } };
  const claims = await Promise.all([f.routing.consumeStart(start), f.routing.consumeStart(start)]);
  assert.equal(claims.filter(Boolean).length, 1);
  const replay = await webhookReply(f, 100);
  assert.equal(replay.code, 200); assert.ok(!replay.xml.includes("<Stream"));
  assert.equal(await f.routing.consumeStart(start), null);
});
test("expired and conflicting webhook replays acknowledge without renewing or switching", async () => {
  const f = fixture(); await webhookReply(f, 101);
  const grant = [...f.grants.values()][0]; const expiry = grant.expires;
  const conflict = await webhookReply(f, 101, "+14165550102");
  assert.equal(conflict.code, 200); assert.ok(!conflict.xml.includes("<Stream"));
  assert.equal(grant.tenant_id, 7); assert.equal(grant.expires, expiry);
  f.advance(60001);
  const expired = await webhookReply(f, 101);
  assert.equal(expired.code, 200); assert.ok(!expired.xml.includes("<Stream"));
  assert.equal(f.grants.size, 1); assert.equal(grant.expires, expiry);
});
test("damaged retry ciphertext never issues another capability", async () => {
  const f = fixture(); await webhookReply(f, 102);
  [...f.grants.values()][0].ciphertext = "invalid";
  const retry = await webhookReply(f, 102);
  assert.equal(retry.code, 503); assert.equal(f.grants.size, 1);
});

class SecuritySocket extends EventEmitter {
  readyState = 1;
  sent = [];
  closeCode = null;
  send(data, done) { this.sent.push(JSON.parse(data)); done?.(); }
  close(code) { this.closeCode = code; this.readyState = 3; this.emit("close"); }
  terminate() { this.readyState = 3; this.emit("close"); }
  async packet(data, binary = false) {
    const raw = typeof data === "string" ? data : JSON.stringify(data);
    await this.listeners("message")[0]?.(raw, binary);
  }
}
function voiceHarness(f, overrides = {}) {
  const effects = { profiles: [], stt: [], audio: [], destroyed: 0, speechComplete: 0 };
  const controller = {
    handleCallStarted: (id, meta) => store.createSession(id, meta),
    handleCallEnded: (id) => { if (store.getSession(id)) store.removeSession(id); },
    handleGreeting: () => ({ shouldSpeak: false }),
    handleTranscriptPartial() {}, handleTranscriptFinal() {}, handleProcessingResult() {},
    prepareSpeech() { return true; }, claimSpeech() { return {}; }, isSpeechCurrent() { return true; }, cancelSpeech() {},
    handleSpeechFailed() {}, handleSpeechInterrupted() {},
    handleSpeak() { return true; }, handleSpeechComplete() { effects.speechComplete += 1; }, handleCallerTurn() {},
    ...overrides.controller,
  };
  const route = isolated("src/routes/twilio.js", {
    dotenv: { config() {} },
    "../../retriever": { retrieveAnswer: () => { throw new Error("Unexpected KB access"); } },
    "../../tts": { synthesizeSpeech: overrides.tts || (async () => Buffer.alloc(80)) },
    "../brain/utils/sttGoogle": { createStreamingTranscriber: (opts) => {
      effects.stt.push(opts);
      if (overrides.synchronousSttError) opts.onError(new Error("synthetic synchronous initialization error"));
      return { destroy() { effects.destroyed += 1; }, writeAudio(b) { effects.audio.push(b); } };
    } },
    "../brain/utils/voiceProfileLoader": { getTenantVoiceProfile: async (tenantId, lang) => {
      effects.profiles.push({ tenantId, lang });
      return overrides.profile ? overrides.profile(tenantId, lang) : { lang_code: lang };
    } },
    "../voice/twilioRouting": { getRouting: () => overrides.routing || f.routing },
    "../voice/sessionController": controller,
    ...(overrides.security ? { "../voice/streamSecurity": overrides.security } : {}),
  }, overrides.env, overrides.signalApi);
  return { route, effects };
}
function assertNoProviders(effects) {
  assert.equal(effects.profiles.length, 0); assert.equal(effects.stt.length, 0); assert.equal(effects.audio.length, 0);
}
test("malformed, binary, oversized and unexpected messages never initialize providers", async () => {
  const f = fixture(); const { route, effects } = voiceHarness(f);
  for (const [packet, binary, code] of [["{", false, 1008], ["null", false, 1008], ["[]", false, 1008],
    [{ event: "unknown" }, false, 1008], [{ event: "connected" }, true, 1003],
    ["x".repeat(16385), false, 1009], [{ event: "media", media: { payload: "!!!!" } }, false, 1008],
    [{ event: "media", media: { payload: "AAAA" } }, false, 1008]]) {
    const ws = new SecuritySocket(); await route.handleTwilioStream(ws, {}); await ws.packet(packet, binary);
    assert.equal(ws.closeCode, code); assertNoProviders(effects);
  }
});
test("concurrent start messages perform only one claim and no duplicate initialization", async () => {
  const f = fixture(); let finish; let claims = 0;
  const routing = { consumeStart: () => { claims += 1; return new Promise((resolve) => { finish = resolve; }); } };
  const { route, effects } = voiceHarness(f, { routing });
  const ws = new SecuritySocket(); await route.handleTwilioStream(ws, {});
  const start = await issue(f, 110);
  const first = ws.packet({ event: "start", start });
  await ws.packet({ event: "start", start });
  finish(await f.routing.consumeStart(start)); await first;
  assert.equal(claims, 1); assert.equal(ws.closeCode, 1008); assertNoProviders(effects);
  assert.equal(store.getSession(call(110)), undefined);
});
test("early media is bounded and delivered after initialization; stop cleans once", async () => {
  const f = fixture(); let finish;
  const { route, effects } = voiceHarness(f, { profile: () => new Promise((resolve) => { finish = resolve; }) });
  const ws = new SecuritySocket(); await route.handleTwilioStream(ws, {});
  const start = await issue(f, 111);
  const initialization = ws.packet({ event: "start", start });
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  await ws.packet({ event: "media", streamSid: stream, media: { payload: Buffer.alloc(160, 255).toString("base64") } });
  assert.equal(effects.stt.length, 0);
  finish({ lang_code: "fr-CA" }); await initialization;
  assert.equal(effects.stt[0].languageCode, "fr-CA"); assert.equal(effects.audio.length, 1);
  assert.equal(store.getSession(call(111)).tenantId, 7);
  await ws.packet({ event: "stop", stop: { callSid: call(111) } });
  assert.equal(store.getSession(call(111)), undefined); assert.equal(effects.destroyed, 1);
  ws.emit("close"); assert.equal(effects.destroyed, 1);
  effects.stt[0].onFinal("late final"); assert.equal(ws.__voiceTurnTimer, null);
});
test("initialization buffer overflow and disconnect cancel pending voice startup", async () => {
  for (const overflow of [true, false]) {
    const f = fixture(); let finish;
    const { route, effects } = voiceHarness(f, { profile: () => new Promise((resolve) => { finish = resolve; }) });
    const ws = new SecuritySocket(); await route.handleTwilioStream(ws, {});
    const start = await issue(f, overflow ? 112 : 113);
    const initialization = ws.packet({ event: "start", start });
    while (!finish) await new Promise((resolve) => setImmediate(resolve));
    if (overflow) {
      for (let i = 0; i < 129; i += 1) await ws.packet({ event: "media", media: { payload: "AAAA" } });
      assert.equal(ws.closeCode, 1009);
    } else ws.close(1000);
    finish({ lang_code: "fr-CA" }); await initialization;
    assert.equal(effects.stt.length, 0); assert.equal(store.getSession(start.callSid), undefined);
  }
});
test("late TTS, provider errors and mismatched stream metadata cannot escape cleanup", async () => {
  const f = fixture(); let finish;
  const { route, effects } = voiceHarness(f, { controller: { handleGreeting: () => ({ shouldSpeak: true, replyText: "Hello" }) },
    tts: () => new Promise((resolve) => { finish = resolve; }) });
  const ws = new SecuritySocket(); await route.handleTwilioStream(ws, {});
  const start = await issue(f, 114); const initialization = ws.packet({ event: "start", start });
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  effects.stt[0].onError(new Error("synthetic provider failure"));
  finish(Buffer.alloc(80)); await initialization;
  assert.equal(ws.sent.length, 0); assert.equal(effects.destroyed, 1); assert.equal(store.getSession(start.callSid), undefined);
  const next = new SecuritySocket(); await route.handleTwilioStream(next, {});
  const other = await issue(f, 115);
  // This harness greets with delayed TTS, so finish its greeting before testing stream mismatch.
  const pending = next.packet({ event: "start", start: other });
  const previousFinish = finish;
  while (finish === previousFinish) await new Promise((resolve) => setImmediate(resolve));
  finish(Buffer.alloc(80)); await pending;
  await next.packet({ event: "media", streamSid: `MZ${"d".repeat(32)}`, media: { payload: "AAAA" } });
  assert.equal(next.closeCode, 1008); assert.equal(store.getSession(other.callSid), undefined);
});

test("real express-ws transport preserves admission, audio, marks and session cleanup", async (t) => {
  const http = require("node:http"); const { once } = require("node:events");
  const WebSocket = require("ws");
  const f = fixture(); const { route, effects } = voiceHarness(f);
  const app = express(); const server = http.createServer(app);
  // Execute the exact initialization used by the root entry point without starting its services.
  const source = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
  const initialization = source.match(/require\("express-ws"\)\(app, server, \{ wsOptions: require\("\.\/src\/voice\/streamSecurity"\)\.WS_OPTIONS \}\);/);
  assert.ok(initialization, "Root must install the bounded transport options");
  vm.runInNewContext(initialization[0], { app, server, require: createRequire(path.join(__dirname, "../index.js")) });
  app.ws("/ws/twilio-stream", route.handleTwilioStream);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `ws://127.0.0.1:${server.address().port}/ws/twilio-stream`;
  const bad = new WebSocket(url); await once(bad, "open");
  const badClosed = once(bad, "close"); bad.send("{");
  assert.equal((await badClosed)[0], 1008); assertNoProviders(effects);
  const oversized = new WebSocket(url); await once(oversized, "open");
  const oversizedClosed = once(oversized, "close"); oversized.send("x".repeat(16385));
  assert.equal((await oversizedClosed)[0], 1009); assertNoProviders(effects);
  const transportLimit = new WebSocket(url); await once(transportLimit, "open");
  const transportClosed = once(transportLimit, "close"); transportLimit.send("x".repeat(1024 * 1024 + 1));
  assert.equal((await transportClosed)[0], 1009); assertNoProviders(effects);
  const client = new WebSocket(url); await once(client, "open");
  assert.equal(client.extensions, "");
  const start = await issue(f, 116);
  client.send(JSON.stringify({ event: "connected" }));
  client.send(JSON.stringify({ event: "start", start }));
  client.send(JSON.stringify({ event: "media", streamSid: stream, media: { payload: Buffer.alloc(160, 255).toString("base64") } }));
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 2000;
    const check = () => effects.audio.length ? resolve() : Date.now() > deadline ? reject(new Error("Audio not delivered")) : setTimeout(check, 5);
    check();
  });
  assert.equal(store.getSession(start.callSid).tenantId, 7);
  assert.equal(effects.stt[0].languageCode, "fr-CA");
  // A mark with no matching playback does not fabricate speech completion.
  client.send(JSON.stringify({ event: "mark", streamSid: stream, mark: { name: "unmatched" } }));
  const closed = once(client, "close"); client.send(JSON.stringify({ event: "stop", streamSid: stream, stop: { callSid: start.callSid } }));
  assert.equal((await closed)[0], 1000);
  assert.equal(effects.speechComplete, 0); assert.equal(effects.destroyed, 1);
  assert.equal(store.getSession(start.callSid), undefined);
});

test("valid greeting TTS preserves media framing and matching playback marks", async () => {
  const f = fixture(); const seen = [];
  const { route, effects } = voiceHarness(f, { controller: { handleGreeting: () => ({ shouldSpeak: true, replyText: "Hello" }) },
    tts: async (_text, language, options) => { seen.push({ language, ...options }); return Buffer.alloc(80); } });
  const ws = new SecuritySocket(); await route.handleTwilioStream(ws, {});
  const start = await issue(f, 117); await ws.packet({ event: "start", start });
  assert.equal(seen[0].tenantId, 7); assert.equal(seen[0].language, "fr-CA"); assert.equal(seen[0].regionCode, "CA");
  assert.equal(seen[0].outputFormat, "ulaw_8000");
  assert.equal(ws.sent[0].event, "media"); assert.equal(ws.sent[0].streamSid, stream);
  assert.equal(Buffer.from(ws.sent[0].media.payload, "base64").length, 80);
  assert.equal(ws.sent[1].event, "mark");
  await ws.packet({ event: "dtmf", streamSid: stream, dtmf: { digit: "1" } });
  assert.equal(ws.closeCode, null); assert.equal(store.getSession(start.callSid).tenantId, 7);
  await ws.packet({ event: "mark", streamSid: stream, mark: ws.sent[1].mark });
  assert.equal(effects.speechComplete, 1);
  ws.close(1000); assert.equal(effects.destroyed, 1); assert.equal(store.getSession(start.callSid), undefined);
});
test("synchronous STT initialization errors destroy the returned provider and session", async () => {
  const f = fixture(); const { route, effects } = voiceHarness(f, { synchronousSttError: true });
  const ws = new SecuritySocket(); await route.handleTwilioStream(ws, {});
  const start = await issue(f, 118); await ws.packet({ event: "start", start });
  assert.equal(ws.closeCode, 1011); assert.equal(effects.destroyed, 1);
  assert.equal(store.getSession(start.callSid), undefined); assert.equal(ws.sent.length, 0);
});
test("explicit workflow intent and configured slots still drive the actual controller", async () => {
  const f = fixture(); const context = await f.routing.consumeStart(await issue(f, 119));
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowExtractor": { extractWorkflowTurn: async () => ({ intent: "capture_request", slot_updates: { request: "synthetic request" } }) },
    "./workflowReplyComposer": { composeReply: async () => "What would you like help with?" },
  });
  controller.handleCallStarted(context.callSid, { routingContext: context });
  const reply = await controller.handleCallerTurn({ callSid: context.callSid, transcript: "a synthetic request", meta: { routingContext: context } });
  assert.equal(reply.tenantId, 7); assert.equal(reply.intent, "capture_request"); assert.equal(reply.slots.request, "synthetic request");
  assert.equal(reply.workflowStatus, "ready_for_confirmation");
  assert.ok(Object.keys(reply.slots).every((key) => Object.hasOwn(context.schema.slot_definitions, key)));
  controller.handleCallEnded(context.callSid);
});

test("infrastructure resolver failures and exceptions return retryable 503 without grants", async () => {
  for (const thrown of [false, true]) {
    let grants = 0;
    const s = createTwilioRouting({ env, query: async () => { grants += 1; throw new Error("must not mint grant"); },
      resolve: async () => { if (thrown) throw new Error("synthetic DB error"); return { ok: false, reason: "ROUTING_UNAVAILABLE" }; } });
    const response = await webhookReply({ routing: s }, thrown ? 601 : 600);
    assert.equal(response.code, 503); assert.equal(grants, 0); assert.ok(!response.xml.includes("<Stream"));
  }
  const f = fixture(); assert.equal((await webhookReply(f, 602, "+14165559999")).code, 403);
  assert.equal(f.grants.size, 0); assert.equal((await webhookReply(f, 602)).code, 200);
});

test("malformed voice requests remain denials rather than infrastructure failures", async () => {
  let reads = 0;
  const s = createTwilioRouting({ env, query: async () => { reads += 1; }, resolve: async () => { reads += 1; } });
  for (const body of [null, [], "invalid", { AccountSid: account, CallSid: { nested: "invalid" } }]) {
    const response = { status(code) { this.code = code; return this; }, send() { return this; } };
    await s.voiceWebhook({ body, headers: { "x-twilio-signature": "invalid" } }, response);
    assert.equal(response.code, 403);
  }
  assert.equal(reads, 0);
});

test("HTTP infrastructure failures advertise retry without Streams and recover safely", async (t) => {
  const f = fixture(); let healthy = false;
  const unavailable = createTwilioRouting({ env, query: async () => { throw new Error("must not create grant"); },
    resolve: async () => ({ ok: false, reason: "ROUTING_UNAVAILABLE" }) });
  const app = express(); app.post("/twilio/voice", express.urlencoded({ extended: false }), (req, res) =>
    (healthy ? f.routing : unavailable).voiceWebhook(req, res));
  const listener = app.listen(0, "127.0.0.1"); await new Promise((r) => listener.once("listening", r));
  t.after(() => new Promise((r) => listener.close(r)));
  const body = { AccountSid: account, CallSid: call(603), To: "+14165550101" };
  const headers = { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN, env.TWILIO_VOICE_WEBHOOK_URL, body) };
  const url = `http://127.0.0.1:${listener.address().port}/twilio/voice`;
  const failed = await fetch(url, { method: "POST", headers, body: new URLSearchParams(body) });
  assert.equal(failed.status, 503); assert.equal(failed.headers.get("retry-after"), "5");
  assert.ok(!(await failed.text()).includes("<Stream")); assert.equal(f.grants.size, 0);
  healthy = true;
  const recovered = await fetch(url, { method: "POST", headers, body: new URLSearchParams(body) });
  assert.equal(recovered.status, 200); assert.ok((await recovered.text()).includes("<Stream")); assert.equal(f.grants.size, 1);
});

function schedulingSchema(operation) {
  const value = schema();
  value.scheduling = { timeZone: "America/Toronto" };
  value.slot_definitions = { reference: { type: "string" }, date: { type: "date" }, time: { type: "time" } };
  const required = operation === "availability" ? ["date", "time"] :
    operation === "cancel" ? ["reference"] : ["reference", "date", "time"];
  value.intents = [{ intent: operation, required_slots: required, optional_slots: [], confirmation_slots: required,
    scheduling: operation === "availability" ? { operation } : { operation, reference_slot: "reference" } }];
  value.intake_profile = { required, optional: [],
    slotQuestions: { reference: "What is your booking reference?", date: "Which date?", time: "Which time?" } };
  return value;
}

const absentPilotStorage = async () => ({ rows: [{ has_revisions: false, has_enrollments: false }] });

function syntheticOptions(context, request, options) {
  if (!["book", "cancel", "reschedule"].includes(request.operation)) return options;
  const provider = require("../src/voice/schedulingProvider");
  const id = "synthetic-transport-claim";
  const binding = provider.describeSchedulingEndpoint(context.tenantId, options.env);
  const query = async sql => sql.includes("SELECT payload")
    ? { rows: [{ payload: provider.serializeRecoveryContext(id, request, binding, { managed: false }) }] }
    : absentPilotStorage();
  return { ...options, dispatchPermit: provider.createDispatchPermit(context, request, id, query) };
}

const fixtureEndpoints = JSON.stringify({
  7: "https://seven.example.test/schedule", 9: "https://nine.example.test/schedule",
});
function transportOptions(dispatch, endpoints = fixtureEndpoints) {
  return {
    readinessQuery: absentPilotStorage,
    env: { ACA_SCHEDULING_PROVIDER_ENDPOINTS: endpoints },
    fetchImpl: (url, options) => dispatch(url, options, JSON.parse(options.body)),
  };
}

function syntheticScheduling(dispatch) {
  const { dispatchSchedulingRequest } = require("../src/voice/schedulingProvider");
  return (context, request) => dispatchSchedulingRequest(context, request,
    syntheticOptions(context, request, transportOptions(dispatch)));
}

function syntheticRecovery(t, providerOptions) {
  let pending;
  const prepared = new Map();
  function load() {
    if (!pending) {
      const { PGlite } = require("@electric-sql/pglite");
      const db = new PGlite();
      t.after(() => db.close());
      pending = (async () => {
        await db.exec("CREATE TABLE public.master_tenants (id integer PRIMARY KEY); INSERT INTO master_tenants VALUES (7),(9)");
        for (const file of ["007_secure_voice_routing.sql", "009_customer_requests.sql", "draft_aca_scheduling_recovery.sql",
          "draft_aca_pilot_readiness.sql", "draft_aca_pilot_dispatch_fence.sql", "draft_aca_integrated_dispatch_acceptance.sql",
          "draft_aca_rb06_scheduling_execution.sql"]) {
          await db.exec(fs.readFileSync(path.join(__dirname, "../migrations", file), "utf8"));
        }
        const { createSchedulingRecovery } = require("../src/voice/schedulingRecovery");
        const recovery = createSchedulingRecovery({
          query: db.query.bind(db), transact: work => db.transaction(tx => work(tx.query.bind(tx))), providerOptions,
        });
        return { db, recovery };
      })();
    }
    return pending;
  }
  async function submit(context, request, options) {
    const { db, recovery } = await load();
    const key = JSON.stringify([context.clusterId, context.workflowVersion]);
    if (!prepared.has(key)) prepared.set(key, db.query(
      "INSERT INTO voice_workflow_definitions VALUES ($1,$2,$3,true) ON CONFLICT DO NOTHING",
      [context.clusterId, context.workflowVersion, JSON.stringify(context.schema)]));
    await prepared.get(key);
    return recovery.submit(context, request, options);
  }
  return { submit, escalateCall: async (...args) => (await load()).recovery.escalateCall(...args) };
}

function schedulingReceipt(request, status, overrides = {}) {
  const { tenantId, operation, requestHash, idempotencyKey } = request;
  return new Response(JSON.stringify({ tenantId, operation: request.mutationOperation ?? operation, requestHash, idempotencyKey,
    receiptId: "synthetic-receipt", status, schedule: request.schedule, ...overrides }));
}

test("ACA025 routes final voice confirmation to its tenant's availability provider and speaks only the acknowledged outcome", async () => {
  const f = fixture();
  for (const tenant of [7, 9]) f.workflows.get(tenant)[0].schema_json = schedulingSchema("availability");
  const requests = [];
  const dispatch = syntheticScheduling((url, options, request) => {
    requests.push(request);
    assert.equal(url.hostname, request.tenantId === 7 ? "seven.example.test" : "nine.example.test");
    assert.equal(options.headers["idempotency-key"], request.idempotencyKey);
    assert.equal(options.redirect, "error");
    return schedulingReceipt(request, request.tenantId === 7 ? "available" : "unavailable");
  });
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowReplyComposer": { composeReply: () => { throw new Error("Unexpected reply composition"); } },
    "./schedulingTurn": isolated("src/voice/schedulingTurn.js", {
      "./schedulingProvider": { ...require("../src/voice/schedulingProvider"), dispatchSchedulingRequest: dispatch },
    }),
    "./workflowExtractor": { extractWorkflowTurn: async () => ({ intent: "availability",
      slot_updates: { date: "2026-12-04", time: "4:30 pm", reference: "ignored" } }) },
  });
  for (const [tenant, number, callNumber] of [[7, "+14165550101", 701], [9, "+14165550102", 901]]) {
    const spoken = [];
    const { route, effects } = voiceHarness(f, { controller, tts: async (reply) => {
      spoken.push(reply);
      return Buffer.alloc(80);
    } });
    const ws = new SecuritySocket();
    await route.handleTwilioStream(ws, {});
    const start = await issue(f, callNumber, number);
    await ws.packet({ event: "start", start });
    try {
      if (!spoken.length) await new Promise((resolve) => setTimeout(resolve, 100));
      const mark = async () => {
        const last = ws.sent.filter((packet) => packet.event === "mark").at(-1);
        if (last) await ws.packet({ event: "mark", streamSid: stream, mark: last.mark });
        while (Date.now() < ws.__acaPlayback.ignoreInboundUntil) {
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
      };
      await mark();
      const providerCalls = requests.length;
      const send = async (text, pattern) => {
        effects.stt[0].onFinal(text);
        const deadline = Date.now() + 2000;
        while (!pattern.test(spoken.at(-1) || "") && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        assert.match(spoken.at(-1), pattern);
        while (ws.__dispatchInFlight && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        await mark();
      };
      await send("Can you check availability?", /^Should I check availability for date 2026-12-04, time .+\?$/);
      assert.equal(requests.length, providerCalls);
      effects.stt[0].onInterim("yes");
      effects.stt[0].onSpeechEnd();
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(requests.length, providerCalls, "interim speech cannot confirm a request");
      await send("yes", tenant === 7 ? /confirmed availability.+No booking was made/ : /confirmed.+unavailable/);
      assert.equal(requests.length, providerCalls + 1);
      assert.deepEqual(Object.keys(requests.at(-1).details), ["date", "time"]);
    } finally {
      ws.close(1000);
    }
  }
});

test("ACA026 dispatches only configured and confirmed changes, with read-only recovery and matching acknowledgements", async t => {
  const f = fixture();
  for (const [tenant, operation] of [[7, "cancel"], [9, "reschedule"]]) {
    f.workflows.get(tenant)[0].schema_json = schedulingSchema(operation);
  }
  const { prepareSchedulingRequest, dispatchSchedulingRequest } = require("../src/voice/schedulingProvider");
  const requests = [];
  let effects = 0;
  let release;
  const options = transportOptions(async (_url, _options, request) => {
    requests.push(request);
    if (request.operation === "reschedule") return schedulingReceipt(request, "rescheduled");
    if (requests.length === 1) {
      effects += 1;
      // Simulate the provider performing the change before the response is lost.
      throw new Error("synthetic disconnect");
    }
    await new Promise((resolve) => { release = resolve; });
    return schedulingReceipt(request, "cancelled");
  });
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowReplyComposer": { composeReply: () => { throw new Error("Unexpected reply composition"); } },
    "./schedulingTurn": isolated("src/voice/schedulingTurn.js", {
      "./schedulingProvider": { prepareSchedulingRequest, dispatchSchedulingRequest },
      "./schedulingRecovery": syntheticRecovery(t, options),
    }, { ACA_SCHEDULING_RECOVERY_ENABLED: "true" }),
    "./workflowExtractor": { extractWorkflowTurn: async ({ utterance }) => ({
      intent: utterance.includes("reschedule") ? "reschedule" : "cancel",
      slot_updates: utterance.includes("details") ? { reference: "TEST-BOOKING", date: "2026-12-05", time: "4:30 pm" } : {},
    }) },
  });
  const cancel = await f.routing.consumeStart(await issue(f, 702));
  const reschedule = await f.routing.consumeStart(await issue(f, 902, "+14165550102"));
  const turn = (ctx, transcript) => controller.handleCallerTurn({ callSid: ctx.callSid, transcript });
  for (const ctx of [cancel, reschedule]) controller.handleCallStarted(ctx.callSid, { routingContext: ctx });
  try {
    assert.throws(() => prepareSchedulingRequest(cancel, "reschedule", {}), /NOT_CONFIGURED/);
    assert.throws(() => prepareSchedulingRequest({ ...cancel }, "cancel", {}), /UNVERIFIED/);
    assert.equal((await turn(cancel, "cancel")).replyType, "scheduling_collect");
    assert.equal((await turn(cancel, "cancel details")).replyType, "scheduling_confirmation");
    assert.equal((await turn(cancel, "no")).replyType, "scheduling_acknowledgement");
    assert.equal(requests.length, 0);
    assert.equal((await turn(cancel, "cancel details")).replyType, "scheduling_confirmation");
    assert.equal((await turn(reschedule, "reschedule details")).replyType, "scheduling_confirmation");
    assert.equal(requests.length, 0);
    assert.equal(await dispatchSchedulingRequest(reschedule,
      prepareSchedulingRequest(cancel, "cancel", { reference: "TEST-BOOKING" })), "unconfirmed");
    assert.equal((await turn(cancel, "yes")).replyType, "scheduling_unconfirmed");
    assert.equal((await turn(cancel, "change the details")).replyType, "scheduling_unconfirmed");
    assert.equal(requests.length, 1);
    const first = turn(cancel, "yes");
    const duplicate = turn(cancel, "yes");
    await untilVoice(() => typeof release === "function");
    assert.equal(requests.length, 2);
    release();
    assert.equal((await first).replyType, "scheduling_cancelled");
    assert.equal((await duplicate).replyType, "scheduling_cancelled");
    assert.equal(requests[1].operation, "reconcile");
    assert.equal(requests[1].requestHash, requests[0].requestHash);
    assert.equal(requests[1].idempotencyKey, requests[0].idempotencyKey);
    assert.equal(effects, 1);
    assert.equal((await turn(reschedule, "yes")).replyType, "scheduling_rescheduled");
    assert.equal(requests[2].tenantId, 9);
    assert.equal(requests[2].referenceSlot, "reference");
    assert.equal(requests[2].details.date, "2026-12-05");
  } finally {
    for (const ctx of [cancel, reschedule]) controller.handleCallEnded(ctx.callSid);
  }
});

test("provider failures and unmatched receipts cannot acknowledge any scheduling operation", async () => {
  const f = fixture();
  f.workflows.get(7)[0].schema_json = schedulingSchema("reschedule");
  const context = await f.routing.consumeStart(await issue(f, 703));
  const { prepareSchedulingRequest, dispatchSchedulingRequest } = require("../src/voice/schedulingProvider");
  const request = prepareSchedulingRequest(context, "reschedule", {
    reference: "TEST-BOOKING", date: "2026-12-05", time: "4:30 pm",
  });
  assert.throws(() => validateWorkflowSchema({ ...schedulingSchema("reschedule"),
    intents: [{ ...schedulingSchema("reschedule").intents[0], scheduling: { operation: "reschedule" } }],
  }), /INVALID_WORKFLOW_SCHEMA/);
  assert.equal(await dispatchSchedulingRequest(context, request, { env: {},
    fetchImpl: () => assert.fail("missing tenant endpoint must not call the provider") }), "not_configured");
  const attempts = [
    () => new Response(null, { status: 202 }),
    () => new Response(null, { status: 409 }),
    () => new Response(null, { status: 503 }),
    () => new Response("not JSON"),
    () => new Response(" ".repeat(4097)),
    (_url, _options, body) => schedulingReceipt(body, "rescheduled", { tenantId: 9 }),
    (_url, _options, body) => schedulingReceipt(body, "rescheduled", { requestHash: "mismatch" }),
    (_url, _options, body) => schedulingReceipt(body, "rescheduled", { receiptId: "" }),
    (_url, _options, body) => schedulingReceipt(body, "available"),
  ];
  for (const response of attempts) {
    let dispatches = 0;
    const result = await syntheticScheduling((...args) => { dispatches += 1; return response(...args); })(context, request);
    assert.equal(result, "unconfirmed");
    assert.equal(dispatches, 1, "no automatic attempt after an uncertain outcome");
  }
  assert.equal(await syntheticScheduling((_url, _options, body) =>
    schedulingReceipt(body, "rejected"))(context, request), "rejected");
  let aborted = false;
  assert.equal(await dispatchSchedulingRequest(context, request, syntheticOptions(context, request, {
    readinessQuery: absentPilotStorage,
    env: { ACA_SCHEDULING_PROVIDER_ENDPOINTS: '{"7":"https://seven.example.test/schedule"}' },
    timeoutMs: 25,
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
      const hold = setTimeout(() => reject(new Error("abort missing")), 1000);
      signal.addEventListener("abort", () => {
        aborted = true;
        clearTimeout(hold);
        reject(signal.reason);
      }, { once: true });
    }),
  })), "unconfirmed");
  assert.equal(aborted, true);
});

function commercialSchedulingSchema(operation) {
  const value = schedulingSchema("availability");
  Object.assign(value.intents[0], { intent: operation, scheduling: { operation } });
  return value;
}

const commercialSlots = { date: "2026-12-05", time: "4:30 pm" };
const providerQuote = () => ({
  quoteId: "quote-1", amount: "125.50", currency: "CAD", expiresAt: Date.now() + 60_000,
});

function commercialSchedulingController(t, operation, fetchImpl, {
  endpoints = { 7: "https://seven.example.test/schedule", 9: "https://nine.example.test/schedule" },
  requestTransact,
} = {}) {
  const provider = require("../src/voice/schedulingProvider");
  const providerOptions = {
    readinessQuery: absentPilotStorage,
    env: { ACA_SCHEDULING_PROVIDER_ENDPOINTS: JSON.stringify(endpoints) },
    fetchImpl: (url, options) => fetchImpl(url, JSON.parse(options.body), options),
  };
  const schedulingTurn = isolated("src/voice/schedulingTurn.js", {
    "./schedulingProvider": {
      ...provider,
      dispatchSchedulingReceipt: (context, request) => provider.dispatchSchedulingReceipt(context, request, providerOptions),
    },
    "./schedulingRecovery": syntheticRecovery(t, providerOptions),
    "./confirmedRequestStore": {
      saveConfirmedRequest: (context, intent, slots) => {
        assert.ok(requestTransact, "unexpected staff request");
        return require("../src/voice/confirmedRequestStore").saveConfirmedRequest(context, intent, slots, { transact: requestTransact });
      },
    },
  }, { ACA_SCHEDULING_RECOVERY_ENABLED: "true" });
  return isolated("src/voice/sessionController.js", {
    "./schedulingTurn": schedulingTurn,
    "./workflowReplyComposer": { composeReply: () => { throw new Error("unexpected model-composed scheduling reply"); } },
    "./workflowExtractor": { extractWorkflowTurn: async () => ({
      intent: operation,
      slot_updates: commercialSlots,
      handoff_required: operation === "handoff",
    }) },
  });
}

test("ACA038 binds authoritative pricing to the tenant, intent and quoted details", async t => {
  const f = fixture();
  for (const tenant of [7, 9]) f.workflows.get(tenant)[0].schema_json = commercialSchedulingSchema("quote");
  const requests = [];
  const controller = commercialSchedulingController(t, "quote", (url, request) => {
    requests.push({ request, host: url.hostname });
    return schedulingReceipt(request, "available", { ...providerQuote(), tenantId: 7 });
  });
  for (const [tenant, phone] of [[7, "+14165550101"], [9, "+14165550102"]]) {
    const context = await f.routing.consumeStart(await issue(f, 830 + tenant, phone));
    controller.handleCallStarted(context.callSid, { routingContext: context });
    try {
      const turn = (transcript) => controller.handleCallerTurn({ callSid: context.callSid, transcript });
      const prompt = await turn("Check the price and availability");
      assert.equal(prompt.replyType, "scheduling_confirmation");
      assert.doesNotMatch(prompt.replyText, /125\.50/);
      const reply = await turn("yes");
      assert.equal(requests.at(-1).request.operation, "quote");
      assert.equal(requests.at(-1).request.tenantId, tenant);
      assert.equal(requests.at(-1).host, tenant === 7 ? "seven.example.test" : "nine.example.test");
      if (tenant === 7) {
        assert.equal(reply.replyType, "scheduling_quoted");
        assert.match(reply.replyText, /125\.50 CAD/);
      } else {
        assert.equal(reply.replyType, "scheduling_unconfirmed");
        assert.doesNotMatch(reply.replyText, /125\.50|confirmed availability/);
      }
    } finally {
      controller.handleCallEnded(context.callSid);
    }
  }
});

test("ACA039 sends the quoted booking from the Twilio path only after caller confirmation", async t => {
  const f = fixture();
  f.workflows.get(7)[0].schema_json = commercialSchedulingSchema("book");
  const calls = [];
  const controller = commercialSchedulingController(t, "book", (_url, request, options) => {
    calls.push(request);
    assert.equal(options.headers["idempotency-key"], request.idempotencyKey);
    if (request.operation === "quote") return schedulingReceipt(request, "available", providerQuote());
    const { quoteId, amount, currency } = request.quote;
    return schedulingReceipt(request, "booked", { quoteId, amount, currency, bookingId: "booked-1" });
  });
  const spoken = [];
  const { route, effects } = voiceHarness(f, { controller, tts: async (reply) => {
    spoken.push(reply);
    return Buffer.alloc(80);
  } });
  const ws = new SecuritySocket();
  await route.handleTwilioStream(ws, {});
  await ws.packet({ event: "start", start: await issue(f, 839) });
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 3000;
    while (!predicate() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    assert.ok(predicate(), "timed out waiting for the synthetic voice turn");
  };
  const completePlayback = async (markNumber) => {
    const marks = () => ws.sent.filter((packet) => packet.event === "mark");
    await waitFor(() => marks().length === markNumber && !ws.__dispatchInFlight);
    await ws.packet({ event: "mark", streamSid: stream, mark: marks().at(-1).mark });
    await waitFor(() => Date.now() >= ws.__acaPlayback.ignoreInboundUntil);
  };
  try {
    await completePlayback(1);
    effects.stt[0].onFinal("I'd like to book these details");
    await waitFor(() => spoken.length === 2 && !ws.__dispatchInFlight);
    assert.match(spoken.at(-1), /125\.50 CAD\. Should I book it\?/);
    assert.deepEqual(calls.map(request => request.operation), ["quote"]);

    effects.stt[0].onSpeechStart();
    await waitFor(() => Date.now() >= ws.__acaPlayback.ignoreInboundUntil);
    effects.stt[0].onFinal("yes");
    await completePlayback(3);
    assert.match(spoken.at(-1), /125\.50 CAD\. Should I book it\?/);
    assert.deepEqual(calls.map(request => request.operation), ["quote", "quote"]);

    effects.stt[0].onFinal("yes");
    await completePlayback(4);
    assert.match(spoken.at(-1), /provider confirmed your booking at 125\.50 CAD/);
    assert.deepEqual(calls.map(request => request.operation), ["quote", "quote", "book"]);
    assert.equal(calls[2].quote.requestHash, calls[1].requestHash);
    assert.deepEqual(calls[2].details, calls[1].details);
  } finally {
    ws.close(1000);
  }
});

test("ACA039 pins a booking with a mismatched price acknowledgement and coalesces explicit retry", async t => {
  const f = fixture();
  f.workflows.get(7)[0].schema_json = commercialSchedulingSchema("book");
  const commits = new Map();
  const attempts = [];
  let release;
  const controller = commercialSchedulingController(t, "book", async (_url, request) => {
    if (request.operation === "quote") return schedulingReceipt(request, "available", providerQuote());
    attempts.push(request);
    const previous = commits.get(request.idempotencyKey);
    const { quoteId, amount, currency } = (previous || request).quote;
    if (!previous) {
      commits.set(request.idempotencyKey, request);
      return schedulingReceipt(request, "booked", { quoteId, amount: "126.00", currency, bookingId: "booked-2" });
    }
    assert.equal(request.operation, "reconcile");
    assert.equal(request.requestHash, previous.requestHash);
    await new Promise((resolve) => { release = resolve; });
    return schedulingReceipt(request, "booked", { quoteId, amount, currency, bookingId: "booked-2", schedule: previous.schedule });
  });
  const context = await f.routing.consumeStart(await issue(f, 840));
  controller.handleCallStarted(context.callSid, { routingContext: context });
  const turn = (transcript) => controller.handleCallerTurn({ callSid: context.callSid, transcript });
  try {
    assert.equal((await turn("Book this")).replyType, "scheduling_confirmation");
    const mismatch = await turn("yes");
    assert.equal(mismatch.replyType, "scheduling_unconfirmed");
    assert.doesNotMatch(mismatch.replyText, /126\.00|confirmed your booking/);
    assert.equal((await turn("change the price")).replyType, "scheduling_unconfirmed");
    assert.equal(attempts.length, 1);
    const retry = turn("yes");
    const duplicate = turn("yes");
    await untilVoice(() => typeof release === "function");
    assert.equal(attempts.length, 2);
    release();
    for (const reply of await Promise.all([retry, duplicate, turn("yes")])) {
      assert.equal(reply.replyType, "scheduling_booked");
    }
    assert.equal((await turn("yes")).replyType, "scheduling_booked");
    assert.equal(attempts[1].idempotencyKey, attempts[0].idempotencyKey);
    assert.equal(commits.size, 1);
    assert.equal(attempts.length, 2);
  } finally {
    controller.handleCallEnded(context.callSid);
  }
});

test("ACA039 records unavailable booking and configured handoff through the existing durable staff outbox", async t => {
  const { PGlite } = require("@electric-sql/pglite");
  const f = fixture();
  const db = new PGlite();
  try {
    await db.exec("CREATE TABLE public.master_tenants (id INTEGER PRIMARY KEY); INSERT INTO master_tenants VALUES (7), (9)");
    for (const filename of ["007_secure_voice_routing.sql", "009_customer_requests.sql"]) {
      await db.exec(fs.readFileSync(path.join(__dirname, "../migrations", filename), "utf8"));
    }
    const readOutbox = () => db.query(`SELECT r.tenant_id, r.intent, r.details, o.delivered_at
      FROM aca_customer_requests r JOIN aca_request_outbox o ON o.request_id = r.id AND o.tenant_id = r.tenant_id
      ORDER BY r.tenant_id`);
    const scenarios = [
      [7, "+14165550101", "book", 847, false],
      [7, "+14165550101", "book", 848, true],
      [9, "+14165550102", "handoff", 849, false],
    ];
    for (const [tenant, phone, operation, callNumber, terminalRejection] of scenarios) {
      const definition = commercialSchedulingSchema(operation);
      definition.cluster_id = operation + "_fixture";
      Object.assign(f.workflows.get(tenant)[0], { workflow_id: definition.cluster_id, schema_json: definition });
      await db.query("INSERT INTO voice_workflow_definitions VALUES ($1, 1, $2, true) ON CONFLICT DO NOTHING",
        [definition.cluster_id, JSON.stringify(definition)]);
      const context = await f.routing.consumeStart(await issue(f, callNumber, phone));
      let attempts = 0;
      const operations = [];
      const controller = commercialSchedulingController(t, operation, (_url, request) => {
        operations.push(request.operation);
        if (request.operation === "quote") return schedulingReceipt(request, "available", providerQuote());
        return schedulingReceipt(request, "rejected", { quoteId: request.quote.quoteId });
      }, {
        endpoints: terminalRejection ? { 7: "https://seven.example.test/schedule" } : {},
        requestTransact: async work => {
          attempts += 1;
          const result = await db.transaction(tx => work(tx.query.bind(tx)));
          if (attempts === 1) throw new Error("synthetic lost database acknowledgement after commit");
          return result;
        },
      });
      controller.handleCallStarted(context.callSid, { routingContext: context });
      const turn = (transcript) => controller.handleCallerTurn({ callSid: context.callSid, transcript });
      try {
        assert.equal((await turn("I'd like staff to help")).replyType, "scheduling_confirmation");
        assert.equal(attempts, 0);
        if (terminalRejection) {
          const rejected = await turn("yes");
          assert.equal(rejected.replyType, "scheduling_confirmation");
          assert.match(rejected.replyText, /declined the booking/);
        }
        if (operation === "book") {
          assert.equal((await turn("yes")).replyType, "scheduling_staff_consent");
          assert.equal(attempts, 0);
        }
        const consent = operation === "book" ? "send to staff" : "yes";
        assert.equal((await turn(consent)).replyType, "scheduling_handoff_unconfirmed");
        assert.equal((await turn(consent)).replyType, "scheduling_staff_requested");
        assert.equal((await turn(consent)).replyType, "scheduling_staff_requested");
        assert.equal(attempts, 2);
        assert.deepEqual(operations, terminalRejection ? ["quote", "book"] : []);
      } finally {
        controller.handleCallEnded(context.callSid);
      }
    }
    assert.deepEqual((await readOutbox()).rows.map(row => [row.tenant_id, row.intent, row.delivered_at]),
      [[7, "book", null], [7, "book", null], [9, "handoff", null]]);
  } finally {
    await db.close();
  }
});

test("ACA049 reuses the provider contract and rejects unbound, invalid or expired booking quotes", async () => {
  const f = fixture();
  for (const tenant of [7, 9]) f.workflows.get(tenant)[0].schema_json = commercialSchedulingSchema("book");
  const context = await f.routing.consumeStart(await issue(f, 849));
  const other = await f.routing.consumeStart(await issue(f, 949, "+14165550102"));
  const { prepareSchedulingRequest, dispatchSchedulingReceipt } = require("../src/voice/schedulingProvider");
  const quoteRequest = prepareSchedulingRequest(context, "book", commercialSlots);
  const send = (fields) => dispatchSchedulingReceipt(context, quoteRequest, {
    readinessQuery: absentPilotStorage,
    env: { ACA_SCHEDULING_PROVIDER_ENDPOINTS: '{"7":"https://seven.example.test/schedule"}' },
    fetchImpl: () => schedulingReceipt(quoteRequest, "available", { ...providerQuote(), ...fields }),
  });
  for (const fields of [{ amount: 125.5 }, { currency: "ZZZ" }, { expiresAt: 1 },
    { idempotencyKey: "wrong-key" }, { requestHash: "wrong-digest" }]) {
    assert.deepEqual(await send(fields), { status: "unconfirmed" });
  }
  const { quote } = await send({});
  assert.ok(Object.isFrozen(quote));
  assert.throws(() => prepareSchedulingRequest(context, "book", commercialSlots, { ...quote }), /UNVERIFIED/);
  assert.throws(() => prepareSchedulingRequest(context, "book", { ...commercialSlots, time: "9:00 am" }, quote), /MISMATCH/);
  assert.throws(() => prepareSchedulingRequest(other, "book", commercialSlots, quote), /MISMATCH/);
  const booking = prepareSchedulingRequest(context, "book", commercialSlots, quote);
  assert.deepEqual(await dispatchSchedulingReceipt(other, booking, {
    fetchImpl: () => assert.fail("mismatched tenant must never dispatch"),
  }), { status: "unconfirmed" });
});

const boundedVoiceEnv = { ACA_VOICE_RUNTIME_BOUNDS_ENABLED: "true" };

async function untilVoice(predicate, timeoutMs = 2000) {
  const finish = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < finish) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(predicate(), "voice fixture did not reach the expected state");
}

test("ACA012 bounds an unresponsive model and abandons only the superseded tenant turn", async () => {
  const f = fixture();
  const signalApi = { any: AbortSignal.any, timeout: () => AbortSignal.timeout(30) };
  const seen = [];
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowExtractor": { extractWorkflowTurn: ({ session, signal }) => {
      seen.push([session.tenantId, signal]);
      return new Promise(() => {});
    } },
    "./workflowReplyComposer": { composeReply: () => assert.fail("no second model call after failed extraction") },
  }, boundedVoiceEnv, signalApi);
  const contexts = await Promise.all([[7, "+14165550101"], [9, "+14165550102"]].map(([n, calledNumber]) =>
    f.resolve({ calledNumber, callSid: call(1200 + n), accountSid: account })));
  const owners = contexts.map(() => new AbortController());
  for (const context of contexts) controller.handleCallStarted(context.callSid, { routingContext: context });
  try {
    const turns = contexts.map((context, index) => controller.handleCallerTurn({
      callSid: context.callSid, transcript: "A complete synthetic request", signal: owners[index].signal,
    }));
    await untilVoice(() => seen.length === 2);
    owners[0].abort();
    assert.equal((await turns[0]).shouldSpeak, false);
    assert.equal(seen[1][1].aborted, false);
    await untilVoice(() => seen[1][1].aborted);
    assert.equal((await turns[1]).replyType, "repair");
    assert.ok(contexts.every(context => !store.getSession(context.callSid).schedulingTurn));
  } finally {
    for (const context of contexts) controller.handleCallEnded(context.callSid);
  }
});

test("ACA048 interrupts hanging synthesis and sends the next intact reply without a stale frame", async () => {
  const f = fixture();
  const spoken = [];
  let abandoned;
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowExtractor": { extractWorkflowTurn: async () => ({ intent: "capture_request" }) },
    "./workflowReplyComposer": { composeReply: async () => "Can you share the complete reference?" },
  });
  const intact = "Available on December 5 at 4:30 pm. The provider's price is 125.50 CAD. Reference SYNTHETIC-BOOKING-1234567890. Should I book it?";
  const handleTurn = controller.handleCallerTurn;
  controller.handleCallerTurn = async (args) => {
    const reply = await handleTurn(args);
    return args.transcript === "Here is my new information" ?
      { ...reply, replyType: "scheduling_quoted", replyText: intact } : reply;
  };
  const { route, effects } = voiceHarness(f, {
    env: boundedVoiceEnv,
    controller,
    tts: (text, _lang, { signal }) => {
      spoken.push(text);
      if (spoken.length === 2) {
        abandoned = signal;
        return new Promise(() => {});
      }
      return Buffer.alloc(80);
    },
  });
  const ws = new SecuritySocket();
  await route.handleTwilioStream(ws, {});
  await ws.packet({ event: "start", start: await issue(f, 1210) });
  const mark = () => ws.sent.filter(frame => frame.event === "mark").at(-1);
  try {
    await untilVoice(() => !!mark());
    await ws.packet({ event: "mark", streamSid: stream, mark: mark().mark });
    await untilVoice(() => Date.now() >= ws.__acaPlayback.ignoreInboundUntil);
    effects.stt[0].onFinal("I have a synthetic request");
    await untilVoice(() => !!abandoned);
    effects.stt[0].onSpeechStart();
    effects.stt[0].onFinal("Here is my new information");
    await untilVoice(() => ws.sent.filter(frame => frame.event === "media").length === 2);
    assert.ok(abandoned.aborted);
    assert.equal(spoken.length, 3);
    assert.equal(spoken.at(-1), intact);
    assert.equal(ws.sent.filter(frame => frame.event === "mark").length, 2);
  } finally {
    ws.close(1000);
  }
});

test("ACA012 observes latency only when the current media frame is accepted", async () => {
  const f = fixture();
  const samples = [];
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowExtractor": { extractWorkflowTurn: async () => ({ intent: "capture_request" }) },
    "./workflowReplyComposer": { composeReply: async () => "What is your request?" },
    "../monitor/resilienceMetrics": { observeVoiceResponseMs: ms => samples.push(ms) },
  });
  const { route, effects } = voiceHarness(f, { controller, env: boundedVoiceEnv });
  let pending;
  const ws = new SecuritySocket();
  const send = ws.send.bind(ws);
  ws.send = (raw, callback) => {
    if (JSON.parse(raw).event === "media" && ws.sent.some(frame => frame.event === "mark")) pending = callback;
    else send(raw, callback);
  };
  await route.handleTwilioStream(ws, {});
  await ws.packet({ event: "start", start: await issue(f, 1211) });
  try {
    const greeting = ws.sent.find(frame => frame.event === "mark");
    await ws.packet({ event: "mark", streamSid: stream, mark: greeting.mark });
    await untilVoice(() => Date.now() >= ws.__acaPlayback.ignoreInboundUntil);
    effects.stt[0].onFinal("I need some assistance");
    await untilVoice(() => !!pending);
    assert.deepEqual(samples, []);
    pending();
    await untilVoice(() => samples.length === 1);
    assert.ok(Number.isFinite(samples[0]) && samples[0] >= 0);
    await untilVoice(() => ws.sent.filter(frame => frame.event === "mark").length === 2);
    await ws.packet({ event: "mark", streamSid: stream, mark: { name: "unmatched" } });
    assert.equal(ws.__acaPlayback.active, true);
    const lastMark = ws.sent.filter(frame => frame.event === "mark").at(-1);
    await ws.packet({ event: "mark", streamSid: stream, mark: lastMark.mark });
    assert.equal(ws.__acaPlayback.active, false);
    assert.equal(samples.length, 1);
  } finally {
    ws.close(1000);
  }
});

test("ACA088 releases a replaced STT stream and stops feeding a backpressured session", () => {
  const streams = [];
  class SyntheticStream extends EventEmitter {
    constructor() { super(); this.calls = 0; this.destroyed = 0; }
    write() { this.calls++; return false; }
    destroy() { this.destroyed++; }
  }
  const stt = isolated("src/brain/utils/sttGoogle.js", {
    "@google-cloud/speech": { SpeechClient: class {
      streamingRecognize() { const next = new SyntheticStream(); streams.push(next); return next; }
    } },
  });
  const finals = [];
  const failures = [];
  const first = stt.createStreamingTranscriber({
    boundedWrites: true,
    onFinal: text => finals.push(text),
    onError: err => failures.push(err.message),
  });
  const other = stt.createStreamingTranscriber();
  streams[0].emit("error", new Error("unsupported phone_call model"));
  assert.equal(streams[0].destroyed, 1);
  streams[0].emit("error", new Error("stale phone_call model"));
  streams[0].emit("data", { results: [{ isFinal: true, alternatives: [{ transcript: "stale" }] }] });
  assert.equal(streams.length, 3);
  assert.deepEqual(finals, []);
  assert.equal(first.writeAudio(Buffer.alloc(80)), false);
  assert.equal(first.writeAudio(Buffer.alloc(80)), false);
  assert.equal(streams[2].calls, 1);
  assert.deepEqual(failures, ["STT_BACKPRESSURE"]);
  assert.equal(other.isActive(), true);
  first.destroy();
  other.destroy();
  assert.deepEqual(streams.map(s => s.destroyed), [1, 1, 1]);
});

test("ACA088 bounds stalled delivery and missing playback marks without acknowledging either", async () => {
  const f = fixture();
  const signalApi = { any: AbortSignal.any, timeout: () => AbortSignal.timeout(35) };
  const { route, effects } = voiceHarness(f, {
    env: boundedVoiceEnv,
    signalApi,
    controller: { handleGreeting: () => ({ shouldSpeak: true, replyText: "Synthetic greeting" }) },
  });
  const stalled = new SecuritySocket();
  stalled.send = () => {};
  await route.handleTwilioStream(stalled, {});
  const pending = stalled.packet({ event: "start", start: await issue(f, 1212) });
  await untilVoice(() => stalled.closeCode === 1011);
  await pending;
  assert.ok(stalled.listeners("close").every(listener => listener.name !== "closed"));
  assert.equal(store.getSession(call(1212)), undefined);

  const unacknowledged = new SecuritySocket();
  await route.handleTwilioStream(unacknowledged, {});
  await unacknowledged.packet({ event: "start", start: await issue(f, 1213) });
  const deadline = unacknowledged.__acaPlayback.ackDeadline;
  assert.ok(deadline);
  await untilVoice(() => unacknowledged.closeCode === 1011, 6000);
  assert.equal(unacknowledged.closeCode, 1011);
  assert.equal(effects.speechComplete, 0);
  assert.equal(effects.destroyed, 2);
  assert.equal(store.getSession(call(1213)), undefined);
});

test("default WebSocket callback timeout cannot acknowledge an unsent quoted booking prompt", async t => {
  const f = fixture();
  f.workflows.get(7)[0].schema_json = commercialSchedulingSchema("book");
  const calls = [];
  const controller = commercialSchedulingController(t, "book", (_url, request) => {
    calls.push(request.operation);
    return schedulingReceipt(request, "available", providerQuote());
  });
  const { route, effects } = voiceHarness(f, { controller });
  const ws = new SecuritySocket();
  const send = ws.send.bind(ws);
  let lateCallback;
  ws.send = (raw, callback) => {
    if (JSON.parse(raw).event === "mark" && ws.sent.some(frame => frame.event === "mark")) lateCallback = callback;
    else send(raw, callback);
  };
  await route.handleTwilioStream(ws, {});
  await ws.packet({ event: "start", start: await issue(f, 1214) });
  const greeting = ws.sent.find(frame => frame.event === "mark");
  await ws.packet({ event: "mark", streamSid: stream, mark: greeting.mark });
  await untilVoice(() => Date.now() >= ws.__acaPlayback.ignoreInboundUntil);
  effects.stt[0].onFinal("Please book this fixture");
  await untilVoice(() => !!lateCallback);
  assert.deepEqual(calls, ["quote"]);
  assert.ok(ws.__unplayedConfirmation);
  await untilVoice(() => ws.closeCode === 1011, 6500);
  lateCallback();
  effects.stt[0].onFinal("yes");
  assert.deepEqual(calls, ["quote"]);
  assert.equal(store.getSession(call(1214)), undefined);
  assert.equal(ws.__unplayedConfirmation, null);
  assert.equal(effects.destroyed, 1);
});

test("ACA021/022/028 reads back a correction, withdraws rejection and requires a durable save", async () => {
  const f = fixture();
  const definition = f.workflows.get(7)[0].schema_json;
  definition.slot_definitions.name = { type: "string" };
  const intent = definition.intents[0];
  intent.required_slots.push("name");
  intent.confirmation_slots.push("name");
  definition.intake_profile.required.push("name");
  definition.intake_profile.slotQuestions.name = "What is your name?";
  const saved = [];
  let storageAvailable = false;
  let releaseSave;
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowReplyComposer": { composeReply: async () => ({ reply_text: "Please give the request details." }) },
    "./workflowExtractor": { extractWorkflowTurn: async ({ utterance }) => ({
      intent: "capture_request",
      slot_updates: utterance === "Start a request" ? { request: "synthetic request", name: "Original" } : {},
    }) },
    "./confirmedRequestStore": { saveConfirmedRequest: async (_context, _intent, slots) => {
      if (!storageAvailable) throw new Error("synthetic storage failure");
      saved.push({ ...slots });
      await new Promise(resolve => { releaseSave = resolve; });
      return 1;
    } },
  });
  const context = await f.resolve({ calledNumber: "+14165550101", callSid: call(1622), accountSid: account });
  controller.handleCallStarted(context.callSid, { routingContext: context });
  const turn = transcript => controller.handleCallerTurn({ callSid: context.callSid, transcript });
  try {
    assert.match((await turn("Start a request")).replyText, /Original/);
    const correction = await turn("No my name is Revised");
    assert.equal(correction.replyType, "confirmation");
    assert.match(correction.replyText, /synthetic request.*Revised/);
    assert.doesNotMatch(correction.replyText, /Original/);
    assert.equal(saved.length, 0);
    assert.equal((await turn("No")).replyType, "confirmation_declined");
    assert.notEqual((await turn("Yes")).replyType, "details_confirmed");
    assert.equal(saved.length, 0);
    await turn("Start a request");
    await turn("No my name is Final");
    const failed = await turn("Yes");
    assert.equal(failed.replyType, "request_save_failed");
    assert.doesNotMatch(failed.replyText, /has been recorded|booking confirmed/i);
    assert.equal(saved.length, 0);
    storageAvailable = true;
    const first = turn("Yes");
    const duplicate = turn("Yes");
    await untilVoice(() => Boolean(releaseSave));
    assert.equal(saved.length, 1);
    releaseSave();
    for (const result of await Promise.all([first, duplicate])) {
      assert.equal(result.replyType, "details_confirmed");
    }
    assert.deepEqual(saved, [{ request: "synthetic request", name: "Final" }]);
  } finally {
    controller.handleCallEnded(context.callSid);
  }
});

test("ACA016 repeated non-answers do not replay the same field question", async () => {
  const f = fixture();
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowReplyComposer": { composeReply: async () => ({ reply_text: "What would you like help with?" }) },
    "./workflowExtractor": { extractWorkflowTurn: async ({ utterance }) => ({
      intent: "capture_request",
      slot_updates: utterance === "I need a callback" ? { request: "I need a callback" } : {},
    }) },
  });
  const context = await f.resolve({ calledNumber: "+14165550101", callSid: call(1616), accountSid: account });
  controller.handleCallStarted(context.callSid, { routingContext: context });
  const turn = transcript => controller.handleCallerTurn({ callSid: context.callSid, transcript });
  try {
    const first = await turn("I am not sure");
    assert.equal(first.lastAskedSlot, "request");
    const clarification = await turn("I am not sure");
    assert.notEqual(clarification.replyText, first.replyText);
    assert.equal(clarification.lastAskedSlot, "request");
    const repeated = await turn("I am not sure");
    assert.equal(repeated.shouldSpeak, false);
    assert.deepEqual({ ...store.getSession(context.callSid).slots }, {});
    assert.equal((await turn("I need a callback")).replyType, "confirmation");
  } finally {
    controller.handleCallEnded(context.callSid);
  }
});

test("CRD05 only an intact Twilio intake read-back can authorize one durable request", async () => {
  const f = fixture();
  const saves = [];
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowExtractor": { extractWorkflowTurn: async ({ utterance }) => ({
      intent: "capture_request", slot_updates: utterance === "Start a request" ? { request: "fixture callback" } : {},
    }) },
    "./workflowReplyComposer": { composeReply: async () => ({ reply_text: "Please provide the request." }) },
    "./confirmedRequestStore": { saveConfirmedRequest: async (_context, intent, slots) => {
      saves.push({ intent, ...slots });
      return 1;
    } },
  });
  const spoken = [];
  const { route, effects } = voiceHarness(f, { controller, tts: async text => {
    spoken.push(text);
    return Buffer.alloc(80);
  } });
  const ws = new SecuritySocket();
  await route.handleTwilioStream(ws, {});
  const sid = call(1765);
  const marks = () => ws.sent.filter(packet => packet.event === "mark");
  async function acknowledge(count) {
    await untilVoice(() => marks().length === count && !ws.__dispatchInFlight);
    await ws.packet({ event: "mark", streamSid: stream, mark: marks().at(-1).mark });
    await untilVoice(() => Date.now() >= ws.__acaPlayback.ignoreInboundUntil);
  }
  try {
    await ws.packet({ event: "start", start: await issue(f, 1765) });
    await acknowledge(1);
    effects.stt[0].onFinal("Start a request");
    await untilVoice(() => marks().length === 2 && !ws.__dispatchInFlight);
    assert.match(spoken.at(-1), /fixture callback/);
    assert.ok(ws.__unplayedConfirmation);
    effects.stt[0].onSpeechStart();
    assert.equal(ws.__unplayedConfirmation, null);
    await ws.packet({ event: "mark", streamSid: stream, mark: marks().at(-1).mark });
    await untilVoice(() => Date.now() >= ws.__acaPlayback.ignoreInboundUntil);
    effects.stt[0].onFinal("yes");
    await untilVoice(() => marks().length === 3 && !ws.__dispatchInFlight);
    assert.deepEqual(saves, []);
    await acknowledge(3);
    effects.stt[0].onFinal("yes");
    await untilVoice(() => saves.length === 1 && marks().length === 4 && !ws.__dispatchInFlight);
    assert.match(spoken.at(-1), /recorded/i);
    assert.doesNotMatch(spoken.at(-1), /booking (?:is )?confirmed/i);
    assert.deepEqual(saves, [{ intent: "capture_request", request: "fixture callback" }]);
    assert.equal(store.getSession(sid).workflowStatus, "details_confirmed");
  } finally {
    ws.close(1000);
  }
});

test("CRD06 scheduling non-answers get clarification without replaying the configured question", async () => {
  const f = fixture();
  f.workflows.get(7)[0].schema_json = schedulingSchema("availability");
  const context = await f.routing.consumeStart(await issue(f, 1786));
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowReplyComposer": { composeReply: () => assert.fail("configured scheduling uses the deterministic prompt") },
    "./workflowExtractor": { extractWorkflowTurn: async ({ utterance }) => ({
      intent: "availability", slot_updates: utterance === "December fourth" ? { date: "2026-12-04" } : {},
    }) },
  });
  controller.handleCallStarted(context.callSid, { routingContext: context });
  const turn = transcript => controller.handleCallerTurn({ callSid: context.callSid, transcript });
  try {
    assert.equal((await turn("Check availability")).replyText, "Which date?");
    const repeated = await turn("I am thinking");
    assert.match(repeated.replyText, /need a clear date/);
    assert.equal((await turn("December fourth")).replyText, "Which time?");
  } finally {
    controller.handleCallEnded(context.callSid);
  }
});
