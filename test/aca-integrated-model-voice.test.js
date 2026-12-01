"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { isolated } = require("./helpers/isolated.cjs");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const { createRequire } = require("node:module");
function load(relative, mocks, env = {}) {
  const filename = path.resolve(__dirname, "..", relative);
  const native = createRequire(filename);
  const req = name => Object.hasOwn(mocks, name) ? mocks[name] : native(name);
  req.resolve = native.resolve;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    require: req, module, exports: module.exports, __dirname: path.dirname(filename), __filename: filename,
    process: { env, cwd: () => path.resolve(__dirname, "..") }, console, Buffer,
    setTimeout, clearTimeout, setInterval, clearInterval, AbortController, AbortSignal, URL, URLSearchParams,
  }, { filename });
  return module.exports;
}
const completion = (body, finish_reason = "stop", refusal = null) =>
  ({ choices: [{ finish_reason, message: { content: JSON.stringify(body), refusal } }] });
const { createTenantResolver } = require("../src/voice/tenantResolver");
const store = require("../src/voice/voiceSessionStore");
async function until(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error("Synthetic lifecycle timeout"); await new Promise((r) => setTimeout(r, 5)); }
}
let sequence = 700;
async function harness(t, tenant = 7, scenario = 'valid') {
  const callSid = `CA${String(++sequence).padStart(32, "0")}`; const streamSid = `MZ${String(sequence).padStart(32, '0')}`;
  const schema = { cluster_id: "synthetic", version: 1, slot_definitions: { request: { type: "string" }, detail: { type: "string" } },
    intents: [{ intent: "capture", required_slots: ["request", "detail"], optional_slots: [], confirmation_slots: ["request"] }],
    intake_profile: { required: ["request", "detail"], optional: [], slotQuestions: { request: "Synthetic next question?", detail: "Synthetic detail question?" } } };
  const resolve = createTenantResolver({ query: async (sql) => ({ rows: sql.includes("tenant_phone_numbers") ?
    [{ tenant_id: tenant, is_active: true }] : [{ workflow_id: "synthetic", workflow_version: 1, is_active: true, definition_active: true, schema_json: schema }] }) });
  const context = await resolve({ calledNumber: "+1416555010" + tenant, callSid });
  assert.equal(context.ok, true);
  const calls = [], jobs = []; let stt;
  const env = { OPENAI_API_KEY: "synthetic-only", TTS_PROVIDER: "openai" };
  class ExtractorProvider { constructor() { this.chat = { completions: { create: async req => {
    calls.push({ kind: "extract", payload: JSON.parse(req.messages.at(-1).content) });
    return completion({ intent: "capture", slot_updates: { request: "marker-" + tenant, foreign_slot: "reject-me" } },
      scenario === "truncated" ? "length" : "stop");
  } } }; } }
  class ComposerProvider { constructor() { this.chat = { completions: { create: async req => {
    calls.push({ kind: "compose", payload: JSON.parse(req.messages.at(-1).content) });
    return completion({ reply_text: "UNTRUSTED confirmation" }, "stop", scenario === "refusal" ? "refused" : null);
  } } }; } }
  class SpeechProvider { constructor() { this.audio = { speech: { create: async req => {
    calls.push({ kind: "tts", payload: req });
    return { arrayBuffer: () => new Promise((resolve, reject) => {
      const job = { done: false, succeed(bytes = 80) { this.done = true; resolve(Buffer.alloc(bytes * 6)); },
        fail() { this.done = true; reject(new Error("synthetic TTS failure")); } }; jobs.push(job);
    }) };
  } } }; } }
  const extractor = load("src/voice/workflowExtractor.js", { openai: ExtractorProvider, dotenv: { config() {} } }, env);
  const composer = load("src/voice/workflowReplyComposer.js", { openai: ComposerProvider }, env);
  const speech = load("tts.js", { openai: SpeechProvider, axios: { post: async () => { throw Error("Unexpected ElevenLabs"); } },
    "./src/brain/utils/voiceProfileLoader": { getTenantVoiceProfile: async () => null } }, env);
  const controller = isolated("src/voice/sessionController.js", {
    "./workflowExtractor": extractor, "./workflowReplyComposer": composer,
  });
  const route = isolated("src/routes/twilio.js", {
    dotenv: { config() {} }, "../../retriever": {}, "../../tts": speech,
    "../brain/utils/voiceProfileLoader": { getTenantVoiceProfile: async () => {
      if (tenant === 8) throw Error("synthetic profile unavailable");
      return { lang_code: "en-US" };
    } },
    "../brain/utils/sttGoogle": { createStreamingTranscriber: (options) => { stt = options; return { destroy() {}, writeAudio() {} }; } },
    "../voice/twilioRouting": { getRouting: () => ({ consumeStart: async () => context }) },
    "../voice/sessionController": controller,
  });
  class Socket extends EventEmitter {
    readyState = 1; sent = []; holdMedia = false; failMedia = false; failMark = false; acceptMedia = null;
    send(raw, callback) {
      const data = JSON.parse(raw);
      if (data.event === "mark" && this.failMark) { callback?.(new Error("synthetic mark queue failure")); return; }
      if (data.event === "media" && this.failMedia) { callback?.(new Error("synthetic queue failure")); return; }
      const accept = () => { this.sent.push(data); callback?.(); };
      if (data.event === "media" && this.holdMedia) this.acceptMedia = accept; else accept();
    }
    close() { if (this.readyState !== 3) { this.readyState = 3; this.emit("close"); } }
    async event(data) { await this.listeners("message")[0](JSON.stringify(data)); }
  }
  const ws = new Socket(); await route.handleTwilioStream(ws, {});
  const startup = ws.event({ event: "start", start: { callSid, streamSid } });
  await until(() => jobs.length === 1);
  t.after(async () => { ws.close(); for (const job of jobs) if (!job.done) job.succeed(0); await startup; });
  return { ws, jobs, calls, startup, callSid, controller, context, stt: () => stt,
    lengths: () => ws.sent.filter((m) => m.event === "media").map((m) => Buffer.from(m.media.payload, "base64").length),
    async greet() { jobs[0].succeed(80); await startup; const mark = ws.sent.find((m) => m.event === "mark"); await ws.event({ event: "mark", mark: mark.mark }); await new Promise((r) => setTimeout(r, 140)); },
  };
}

for (const scenario of ["valid", "truncated", "refusal"]) test("real workflow modules through Twilio media: " + scenario, async t => {
  const h = await harness(t, 7, scenario);
  await h.greet();
  h.stt().onFinal("need help");
  await until(() => h.jobs.length === 2);
  h.jobs[1].succeed(160);
  await until(() => !h.ws.__dispatchInFlight);
  assert.deepEqual(h.lengths(), [80, 160]);
  assert.equal(h.calls.filter(x => x.kind === "extract").length, 1);
  assert.equal(h.calls.filter(x => x.kind === "compose").length, 1);
  assert.equal(h.calls.filter(x => x.kind === "tts").length, 2);
  assert.equal(h.calls.at(-1).payload.response_format, "pcm");
  assert.doesNotMatch(h.calls.at(-1).payload.input, /UNTRUSTED confirmation/);
  const session = store.getSession(h.callSid);
  assert.equal(session.tenantId, 7);
  assert.equal(session.confirmationBlocked, true);
  assert.equal(session.slots.foreign_slot, undefined);
  if (scenario === "truncated") assert.notEqual(session.slots.request, "marker-7");
  else assert.equal(session.slots.request, "marker-7");
  for (const m of h.ws.sent.filter(x => x.event === "media"))
    assert.ok(Buffer.from(m.media.payload, "base64").every(x => x === 255));
});
test("separate tenants retain distinct workflow context; failed profile uses default language", async t => {
  const a = await harness(t, 7), b = await harness(t, 8);
  await a.greet(); await b.greet();
  assert.equal(b.stt().languageCode, "en-US");
  const denied = await a.controller.handleCallerTurn({ callSid: a.callSid, transcript: "foreign", meta: { routingContext: b.context } });
  assert.equal(denied.replyType, "routing_error");
  assert.equal(a.calls.filter(x => x.kind === "extract").length, 0);
  for (const h of [a,b]) {
    h.stt().onFinal("need help"); await until(() => h.jobs.length === 2);
    h.jobs[1].succeed(160); await until(() => !h.ws.__dispatchInFlight);
  }
  assert.equal(store.getSession(a.callSid).slots.request, "marker-7");
  assert.equal(store.getSession(b.callSid).slots.request, "marker-8");
  assert.doesNotMatch(JSON.stringify(b.calls), /marker-7/);
  assert.doesNotMatch(JSON.stringify(a.calls), /marker-8/);
});
test("legacy exported STT callback retains established language after invalid model responses", async () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../index.js"), "utf8");
  const start = source.indexOf("// === Language Detection Logic ==="), end = source.indexOf("module.exports = {", start);
  assert.ok(start >= 0 && end > start);
  const seen = [], frames = []; let replies = [];
  const f = vm.runInNewContext(source.slice(start,end) + ";({onSTTResponse})", {
    process: { env: {} }, Buffer, console: { log(){}, warn(){}, error(){} },
    openai: { chat: { completions: { create: async () => {
      assert.ok(replies.length); return replies.shift();
    } } } },
    retrieveAnswer: async (text, tenant, lang) => { seen.push({tenant,lang}); return "synthetic reply"; },
    synthesizeSpeech: async (text, lang) => { seen.push(lang); return Buffer.from([255]); }
  });
  const turn = () => f.onSTTResponse({ results: [{ isFinal: true, alternatives: [{ transcript: "hello" }] }] }, 7, { send: x => frames.push(JSON.parse(x)) });
  const response = (content, finish_reason, refusal = null) => ({ choices: [{ finish_reason, message: { content, refusal } }] });
  replies = [response("en-US","stop"), response("fr-CA","stop")]; await turn();
  replies = [response("ta-IN","length"), response("bad locale","stop")]; await turn();
  assert.deepEqual(seen, [{tenant:7,lang:"fr-CA"},"fr-CA",{tenant:7,lang:"fr-CA"},"fr-CA"]);
  assert.equal(frames.length,2); assert.equal(replies.length,0);
});
