"use strict";

// Regression tests for issue #177: international callback-number capture
// without truncation, validated E.164 only where verified numbering rules
// support it, truthful read-back and no widened exposure of caller numbers.
//
// Evidence forms:
//   T-A  the real src/routes/twilio.js closure, driven through the STT
//        callbacks (onInterim/onFinal/onSpeechEnd) with mocked timers;
//   T-B  the real sessionController/workflowStateEngine/slotEnforcement/
//        workflowReplyComposer, with only I/O boundaries stubbed;
//   T-C  the pure policy module (required lazily inside T-C tests only).
// Every module boundary that can do I/O is stubbed; the harness throws on any
// other module. All fixtures are synthetic and built by concatenation.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "..");
const POLICY = path.join(ROOT, "src/voice/callerNumberPolicy.js");

// ---------------------------------------------------------------------------
// Synthetic fixtures
// ---------------------------------------------------------------------------
const NANP_NSN = "416" + "555" + "0123"; // 555-01xx: fictitious NANP line range
const NANP_ALT = "647" + "555" + "0199";
const NG_NSN = "803" + "123" + "4567";
const NG_NATIONAL = "0" + NG_NSN;
const IN_NSN = "98765" + "43210";

// ---------------------------------------------------------------------------
// Isolation harness (AC-18)
// ---------------------------------------------------------------------------
const REAL_ALLOWED = new Set([
  "src/routes/twilio.js",
  "src/voice/sessionController.js",
  "src/voice/voiceSessionStore.js",
  "src/voice/stateMachine.js",
  "src/voice/voiceLogger.js",
  "src/voice/workflowStateEngine.js",
  "src/voice/workflowReplyComposer.js",
  "src/voice/slotEnforcement.js",
  "src/voice/businessSlotProfiles.js",
  "src/voice/callerNumberPolicy.js",
]);

// Modules that exist only on some lineages; harmless stubs keep the harness
// lineage-agnostic (they are never reached on main).
const LINEAGE_STUBS = {
  "../voice/streamSecurity": {},
  "../voice/twilioRouting": {},
  "../voice/voiceLogger": null, // real on main; see below
  "../db/pool": { query: async () => ({ rows: [] }) },
  "../analytics/billableUsage": {},
  "./confirmedRequestStore": {},
  "../monitor/resilienceMetrics": {},
};

function isBuiltin(request) {
  return request.startsWith("node:") || Module.builtinModules.includes(request);
}

function installHarness(t, { byRequest = {}, byPath = {} }) {
  const originalLoad = Module._load;
  const loaded = [];
  Module._load = function harnessLoad(request, parent, isMain) {
    if (isBuiltin(request)) return originalLoad.apply(this, arguments);
    if (Object.hasOwn(byRequest, request)) return byRequest[request];

    let file;
    try {
      file = Module._resolveFilename(request, parent, isMain);
    } catch (err) {
      if (Object.hasOwn(LINEAGE_STUBS, request) && LINEAGE_STUBS[request]) {
        return LINEAGE_STUBS[request];
      }
      throw new Error(`harness: unresolvable module ${request}: ${err.code}`);
    }

    const rel = path.relative(ROOT, file).split(path.sep).join("/");
    if (Object.hasOwn(byPath, rel)) return byPath[rel];
    if (REAL_ALLOWED.has(rel)) {
      loaded.push(rel);
      return originalLoad.apply(this, arguments);
    }
    if (Object.hasOwn(LINEAGE_STUBS, request) && LINEAGE_STUBS[request]) {
      return LINEAGE_STUBS[request];
    }
    throw new Error(`harness: unstubbed module ${request} (${rel})`);
  };

  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(path.join(ROOT, "src") + path.sep)) delete require.cache[key];
  }

  t.after(() => {
    Module._load = originalLoad;
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(path.join(ROOT, "src") + path.sep)) delete require.cache[key];
    }
  });
  return loaded;
}

// ---------------------------------------------------------------------------
// Lineage B verified-routing adapter (ACA-CM-001)
// ---------------------------------------------------------------------------
// Lineage B admits a session only with a routing context minted by the real
// tenant resolver (voiceSessionStore.createSession refuses anything else).
// The real resolver is loaded once, outside the per-test cache reset, so its
// private WeakSet of validated contexts stays stable across harness installs.
// It is still supplied to each harness explicitly via byPath and is NOT in
// REAL_ALLOWED, so AC-18's refusal of an unstubbed tenantResolver is kept.
// Contexts are minted only through createTenantResolver over synthetic rows;
// nothing in this file forges or marks a context as validated.
const realTenantResolver = require("../src/voice/tenantResolver");
const SYNTH_TENANT_ID = 7001;
const SYNTH_CALLED_NUMBER = "+1" + "416" + "555" + "0100";

async function mintRoutingContext({ callSid, schema, calledNumber, region = null, lang = null, tenantId = SYNTH_TENANT_ID }) {
  const resolve = realTenantResolver.createTenantResolver({
    query: async (sql) => ({
      rows: sql.includes("tenant_phone_numbers")
        ? [{ tenant_id: tenantId, is_active: true, preferred_lang: lang, region }]
        : [{ workflow_id: schema.cluster_id, workflow_version: schema.version, is_active: true,
            definition_active: true, schema_json: schema }],
    }),
  });
  const context = await resolve({ calledNumber: calledNumber || SYNTH_CALLED_NUMBER, callSid });
  if (!realTenantResolver.isValidatedRoutingContext(context)) {
    throw new Error(`harness: synthetic routing context refused (${context && context.reason})`);
  }
  return context;
}

// T-B call setup is synchronous, so validated contexts are minted up front,
// one per synthetic callSid, for each schema variant the suite uses.
const CONTROLLER_CONTEXTS = new Map();
function controllerVariant(opts) {
  return JSON.stringify((opts && opts.extraRequired) || []);
}

function captureConsole(t) {
  const records = [];
  for (const level of ["log", "warn", "error", "info"]) {
    const original = console[level];
    console[level] = (...args) => records.push({ level, args });
    t.after(() => {
      console[level] = original;
    });
  }
  return records;
}

function stringify(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch (_) {
    return String(value);
  }
}

function recordText(record) {
  return record.args.map(stringify).join(" ");
}

async function flush(rounds = 25) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function enableTimers(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 });
}

async function advance(t, ms, step = 10) {
  let remaining = ms;
  while (remaining > 0) {
    const delta = Math.min(step, remaining);
    t.mock.timers.tick(delta);
    remaining -= delta;
    await flush();
  }
}

// ---------------------------------------------------------------------------
// T-A: real route closure
// ---------------------------------------------------------------------------
async function startRouteCall(t, opts = {}) {
  enableTimers(t);
  const records = captureConsole(t);
  const env = { calls: [], tts: [], stt: null, regionReads: 0 };
  const callSid = "CA_SYNTH_" + "0001";

  let store = null;
  const sessionControllerStub = {
    handleCallStarted(sid, meta) {
      const session = store.createSession(sid, meta);
      session.slots = {};
      session.lastAskedSlot = null;
      session.recentTurns = [];
      return session;
    },
    handleGreeting: () => ({ shouldSpeak: false }),
    handleTranscriptPartial: () => {},
    handleTranscriptFinal: (sid, text) => ({ shouldProcess: true, text }),
    handleProcessingResult: (sid, result) => ({
      shouldSpeak: true,
      replyText: result.replyText,
    }),
    handleSpeak: () => {},
    handleSpeechComplete: () => {},
    // Lineage B speech-ownership API: owner identity is tracked on the
    // session so the route's stale-owner checks run against real identities.
    claimSpeech(sid) {
      const session = store.getSession(sid);
      if (!session) return null;
      const owner = {};
      session.__speechOwner = owner;
      return owner;
    },
    isSpeechCurrent(sid, owner) {
      const session = store.getSession(sid);
      return !!session && !!owner && session.__speechOwner === owner;
    },
    cancelSpeech(sid) {
      const session = store.getSession(sid);
      if (!session) return false;
      session.__speechOwner = null;
      return true;
    },
    handleSpeechFailed(sid, owner) {
      const session = store.getSession(sid);
      if (!session || (owner !== undefined && session.__speechOwner !== owner)) return false;
      session.__speechOwner = null;
      return true;
    },
    handleSpeechInterrupted(sid) {
      return sessionControllerStub.cancelSpeech(sid);
    },
    handleCallEnded: (sid) => store.removeSession(sid),
    async handleCallerTurn(args) {
      env.calls.push(args.transcript);
      return { replyText: opts.reply || "Thank you." };
    },
  };

  // Lineage B: the stream is admitted only with a verified routing context.
  const routeSchema = clusterSchema();
  const calledCandidate = opts.customParameters && opts.customParameters.calledNumber;
  const routingContext = await mintRoutingContext({
    callSid,
    schema: routeSchema,
    calledNumber: realTenantResolver.normalizePhoneNumber(calledCandidate) || SYNTH_CALLED_NUMBER,
    region: opts.region || null,
    lang: (opts.profile && opts.profile.language_code) || null,
  });
  const realStreamSecurity = require("../src/voice/streamSecurity");
  const streamSecurity = { ...realStreamSecurity, acquireStream: realStreamSecurity.createStreamSecurity() };

  installHarness(t, {
    byRequest: {
      dotenv: { config: () => ({ parsed: {} }) },
      express: {
        Router: () => ({ get() {}, post() {}, use() {}, all() {} }),
        // Lineage B registers signed form-callback parsers at module load.
        urlencoded: () => (req, res, next) => next(),
      },
      twilio: { twiml: { VoiceResponse: class {} } },
      ws: { OPEN: 1 },
      "../voice/twilioRouting": {
        getRouting: () => ({
          consumeStart: async (start) => (start && start.callSid === callSid ? routingContext : null),
        }),
      },
    },
    byPath: {
      "src/voice/tenantResolver.js": realTenantResolver,
      "src/voice/streamSecurity.js": streamSecurity,
      "retriever.js": { retrieveAnswer: async () => null },
      "tts.js": {
        async synthesizeSpeech(text) {
          env.tts.push(text);
          return null;
        },
      },
      "src/brain/utils/tenantContext.js": {
        async getTenantRegion() {
          env.regionReads += 1;
          return opts.region || null;
        },
      },
      "src/brain/utils/sttGoogle.js": {
        createStreamingTranscriber(callbacks) {
          env.stt = callbacks;
          return { writeAudio() {}, end() {}, destroy() {} };
        },
      },
      "src/brain/utils/voiceProfileLoader.js": {
        async getTenantVoiceProfile() {
          return opts.profile || null;
        },
      },
      "src/voice/sessionController.js": sessionControllerStub,
      "index.js": {},
    },
  });

  store = require("../src/voice/voiceSessionStore");
  const route = require("../src/routes/twilio.js");

  const handlers = {};
  const ws = {
    readyState: 1,
    on(event, fn) {
      handlers[event] = fn;
    },
    // Lineage B stream admission guard (src/voice/streamSecurity.js) API.
    once(event, fn) {
      if (event === "close") ws.__onceClose = fn;
      else handlers[event] = fn;
    },
    close() {
      if (ws.readyState === 3) return;
      ws.readyState = 3;
      if (ws.__onceClose) ws.__onceClose();
      if (handlers.close) handlers.close();
    },
    terminate() {},
    send() {},
  };
  await route.handleTwilioStream(ws, { headers: {} });
  await handlers.message(
    JSON.stringify({
      event: "start",
      start: {
        callSid,
        streamSid: "MZ_SYNTH_" + "0001",
        customParameters: opts.customParameters || {},
      },
    })
  );
  await flush();
  store.getSession(callSid).lastAskedSlot = opts.slot || "phone";

  return {
    env,
    ws,
    records,
    route,
    store,
    callSid,
    async final(text, settleMs = 100) {
      env.stt.onFinal(text);
      await advance(t, settleMs);
    },
    async interim(text) {
      env.stt.onInterim(text);
      await flush();
    },
    async speechEnd(settleMs = 200) {
      env.stt.onSpeechEnd();
      await advance(t, settleMs);
    },
    advance: (ms) => advance(t, ms),
    async stop() {
      await handlers.message(JSON.stringify({ event: "stop", stop: { callSid } }));
      await flush();
    },
    async close() {
      handlers.close();
      await flush();
    },
  };
}

const SETTLE_MS = 2500;
const NO_FIXED_COUNT = /\b(?:\d+|ten|eleven|twelve)[- ]digit/i;

function digitsOf(text) {
  return String(text || "").replace(/\D/g, "");
}

// ---------------------------------------------------------------------------
// T-B: real controller and engine
// ---------------------------------------------------------------------------
function clusterSchema({ extraRequired = [] } = {}) {
  const required = ["party_size", "date", "time", "name", "phone", ...extraRequired];
  const slotDefinitions = {
    intent: { type: "string" },
    party_size: { type: "integer" },
    date: { type: "date" },
    time: { type: "time" },
    name: { type: "string" },
    phone: { type: "phone" },
    special_requests: { type: "string" },
  };
  return {
    cluster_id: "restaurant",
    // Lineage B workflow-schema contract (clusterSchemaLoader.validateWorkflowSchema).
    version: 1,
    businessType: "restaurant",
    slot_definitions: slotDefinitions,
    intents: [
      {
        intent: "reservation",
        required_slots: required,
        optional_slots: [],
        confirmation_slots: required,
      },
    ],
    intake_profile: {
      required,
      optional: [],
      slotQuestions: Object.fromEntries(
        Object.keys(slotDefinitions).map((slot) => [slot, "Synthetic question for " + slot + "?"])
      ),
    },
  };
}

const { before } = require("node:test");
const CONTROLLER_POOL_SIZE = 48;
before(async () => {
  for (const extraRequired of [[], ["special_requests"]]) {
    const variant = controllerVariant({ extraRequired });
    const schema = clusterSchema({ extraRequired });
    const pool = [];
    for (let i = 0; i < CONTROLLER_POOL_SIZE; i += 1) {
      const callSid = "CA_SYNTH_B" + (extraRequired.length ? "X" : "D") + String(i).padStart(4, "0");
      pool.push(await mintRoutingContext({ callSid, schema, tenantId: SYNTH_TENANT_ID + (i % 2) }));
    }
    CONTROLLER_CONTEXTS.set(variant, pool);
  }
});

function loadController(t, opts = {}) {
  const records = captureConsole(t);
  const env = {
    extraction: opts.extraction || { intent: "reservation", slots: {} },
    composerReply: opts.composerReply || "Thanks.",
    prompts: [],
  };
  class OpenAIStub {
    constructor() {
      this.chat = {
        completions: {
          create: async (request) => {
            env.prompts.push(request);
            return {
              choices: [{ message: { content: JSON.stringify({ reply_text: env.composerReply }) } }],
            };
          },
        },
      };
    }
  }
  const schema = clusterSchema(opts.schema || {});
  installHarness(t, {
    byRequest: { openai: OpenAIStub, dotenv: { config: () => ({ parsed: {} }) } },
    byPath: {
      // Lineage B: real resolver (validated-context checks), supplied explicitly.
      "src/voice/tenantResolver.js": realTenantResolver,
      "src/voice/clusterSchemaLoader.js": { loadClusterSchema: async () => schema },
      "src/voice/workflowExtractor.js": {
        extractWorkflowTurn: async () =>
          typeof env.extraction === "function" ? env.extraction() : env.extraction,
      },
    },
  });
  const controller = require("../src/voice/sessionController");
  const engine = require("../src/voice/workflowStateEngine");
  const slotEnforcement = require("../src/voice/slotEnforcement");
  const store = require("../src/voice/voiceSessionStore");
  const variant = controllerVariant(opts.schema);
  return { controller, engine, slotEnforcement, store, env, records, schema, variant };
}

function startControllerCall(ctx, slots, lastAskedSlot = "phone") {
  const pool = CONTROLLER_CONTEXTS.get(ctx.variant);
  if (!pool || !pool.length) throw new Error("harness: verified routing context pool exhausted");
  const routingContext = pool.shift();
  const callSid = routingContext.callSid;
  const session = ctx.controller.handleCallStarted(callSid, { routingContext, source: "twilio" });
  session.slots = { ...slots };
  session.active_intent = "reservation";
  session.lastAskedSlot = lastAskedSlot;
  return { callSid, session };
}

const BOOKING = { intent: "reservation", party_size: "2", date: "tomorrow", time: "7 PM", name: "Alex" };

// ===========================================================================
// AC-1 No truncation (T-A)
// ===========================================================================
const AC1_CASES = [
  { name: "CA national", chunks: [NANP_NSN], expect: NANP_NSN },
  { name: "CA with leading 1", chunks: ["1 416 555 0123"], expect: "1" + NANP_NSN },
  { name: "CA +1", chunks: ["+1 416 555 0123"], expect: "+1" + NANP_NSN },
  { name: "NG national", chunks: ["0803 123 4567"], expect: NG_NATIONAL },
  { name: "NG +234", chunks: ["+234 803 123 4567"], expect: "+234" + NG_NSN },
  { name: "IN national", chunks: ["98765 43210"], expect: IN_NSN },
  { name: "IN +91", chunks: ["+91 98765 43210"], expect: "+91" + IN_NSN },
  { name: "NG spoken plus", chunks: ["plus 234 803 123 4567"], expect: "+234" + NG_NSN },
  { name: "CA +1 split", chunks: ["+1 416", "555 0123"], expect: "+1" + NANP_NSN },
  { name: "NG national split", chunks: ["0803 123", "4567"], expect: NG_NATIONAL },
  { name: "NG +234 split", chunks: ["+234 803", "123 4567"], expect: "+234" + NG_NSN },
  { name: "IN national split", chunks: ["98765", "43210"], expect: IN_NSN },
  { name: "IN +91 split", chunks: ["+91 98765", "43210"], expect: "+91" + IN_NSN },
];

for (const c of AC1_CASES) {
  test(`AC-1 T-A no truncation: ${c.name}`, async (t) => {
    const call = await startRouteCall(t);
    for (const chunk of c.chunks) await call.final(chunk, 400);
    await call.advance(SETTLE_MS + 200);
    assert.deepEqual(call.env.calls, [c.expect], "every digit (and a spoken +) reaches handleCallerTurn exactly once");
  });
}

// ===========================================================================
// AC-2 No early dispatch (T-A)
// ===========================================================================
test("AC-2 T-A NG national spoken in four chunks is not dispatched at 10 digits", async (t) => {
  const call = await startRouteCall(t);
  await call.final("0803", 400);
  await call.final("123", 400);
  await call.final("456", 400);
  assert.deepEqual(call.env.calls, [], "no dispatch at 10 digits");
  await call.final("7", 100);
  await call.advance(SETTLE_MS + 200);
  assert.deepEqual(call.env.calls, [NG_NATIONAL]);
});

// Correction a2 (Solution Architect finding, review-a1): a trunk prefix after
// a "+" calling code is not part of the N(S)N (ITU-T E.164 cl. 7.3.2), so such
// a value is never validated, never final and never dispatched early.
const TRUNK_AFTER_PLUS_CASES = [
  { name: "NG", chunks: ["plus 234, 0803 123 456", "7"], early: "+234" + "0803123456" },
  { name: "IN", chunks: ["plus 91, 0 98765 4321", "0"], early: "+91" + "0987654321" },
];

for (const c of TRUNK_AFTER_PLUS_CASES) {
  test(`AC-2 T-A ${c.name} trunk 0 after a spoken plus is not dispatched early or as E.164`, async (t) => {
    const call = await startRouteCall(t);
    await call.final(c.chunks[0], 400);
    assert.deepEqual(call.env.calls, [], "no dispatch before the caller finishes");
    assert.deepEqual(call.env.tts, [], "no mid-utterance clarification");
    await call.final(c.chunks[1], 400);
    assert.ok(!call.env.calls.includes(c.early), "the truncated value is never dispatched");
    await call.advance(SETTLE_MS + 200);
    assert.deepEqual(call.env.calls, [], "a trunk prefix after + is never dispatched as a number");
    assert.equal(call.env.tts.length, 1, "one clarification after the settle window");
    assert.doesNotMatch(call.env.tts[0], NO_FIXED_COUNT);
  });
}

test("AC-5 T-A a full-length + NSN that fails the plan pattern does not interrupt mid-utterance", async (t) => {
  const call = await startRouteCall(t);
  await call.final("+1 141 655 5012", 400);
  assert.deepEqual(call.env.tts, [], "no clarification while the caller may still be speaking");
  await call.final("3", 400);
  assert.deepEqual(call.env.tts, []);
  await call.advance(SETTLE_MS + 200);
  assert.deepEqual(call.env.calls, [], "never dispatched as a validated number");
  assert.equal(call.env.tts.length, 1, "one clarification after the settle window");
  assert.doesNotMatch(call.env.tts[0], NO_FIXED_COUNT);
});

test("AC-10(a) T-B engine: a trunk 0 after +234 does not reach ready_for_confirmation", async (t) => {
  const { engine, schema } = loadController(t);
  const state = engine.computeWorkflowState({
    clusterSchema: schema,
    session: { active_intent: "reservation", slots: { ...BOOKING, phone: "+234" + "0803123456" } },
    extraction: { intent: "reservation" },
  });
  assert.equal(state.nextMissingSlot, "phone");
  assert.notEqual(state.workflowStatus, "ready_for_confirmation");
});

// ===========================================================================
// AC-3 Ceiling (T-A and T-B)
// ===========================================================================
test("AC-3 T-A more than 15 digits is never dispatched; clarification has no digit count; buffer bounded", async (t) => {
  const call = await startRouteCall(t);
  await call.final("1234 5678 9012", 400);
  await call.final("3456 7890 1234", 400);
  await call.advance(SETTLE_MS + 200);
  assert.deepEqual(call.env.calls, [], "no dispatch of a 16+ digit value or any part of it");
  assert.ok(call.env.tts.length >= 1, "a clarification is spoken");
  for (const text of call.env.tts) assert.doesNotMatch(text, NO_FIXED_COUNT);
  assert.ok((call.ws.__phoneDigits || "").length <= 16, "capture buffer stays bounded");
});

test("AC-3 T-B handleCallerTurn never stores a 16+ digit phone", async (t) => {
  const ctx = loadController(t, {
    extraction: { intent: "reservation", slots: { phone: "12345678901234567" } },
  });
  const { callSid, session } = startControllerCall(ctx, BOOKING);
  await ctx.controller.handleCallerTurn({ callSid, transcript: "1234 5678 9012 3456 7" });
  assert.ok(digitsOf(session.slots.phone).length <= 15, `stored phone ${digitsOf(session.slots.phone).length} digits`);
  assert.notEqual(session.workflowStatus, "ready_for_confirmation");
});

// ===========================================================================
// AC-4 Accumulation (T-A)
// ===========================================================================
test("AC-4 T-A chunk starting with the previous chunk's trailing digits keeps every digit", async (t) => {
  const call = await startRouteCall(t);
  await call.final("416", 400);
  await call.final("555", 400);
  await call.final("5123", 100);
  await call.advance(SETTLE_MS + 200);
  assert.deepEqual(call.env.calls, ["416" + "555" + "5123"]);
});

test("AC-4 T-A a legitimately repeated group is kept", async (t) => {
  const call = await startRouteCall(t);
  await call.final("905", 400);
  await call.final("905", 400);
  await call.final("1234", 100);
  await call.advance(SETTLE_MS + 200);
  assert.deepEqual(call.env.calls, ["905" + "905" + "1234"]);
});

test("AC-4 T-A interim dispatched at speech end, then extending finals", async (t) => {
  const call = await startRouteCall(t);
  await call.interim("416");
  await call.speechEnd(300);
  await call.interim("416 555");
  await call.final("416 555", 400);
  await call.final("0123", 100);
  await call.advance(SETTLE_MS + 200);
  assert.deepEqual(call.env.calls, [NANP_NSN]);
});

test("AC-4 T-A interim then a final that extends it", async (t) => {
  const call = await startRouteCall(t);
  await call.interim("416 555");
  await call.speechEnd(300);
  await call.final("416 555 0123", 100);
  await call.advance(SETTLE_MS + 200);
  assert.deepEqual(call.env.calls, [NANP_NSN]);
});

// ===========================================================================
// AC-5 Settle, clarification and single dispatch (T-A, mock timers)
// ===========================================================================
test("AC-5 T-A no-context number completes only after the settle window, exactly once", async (t) => {
  const call = await startRouteCall(t);
  await call.final("416 555 0123", 100);
  await call.advance(SETTLE_MS - 300);
  assert.deepEqual(call.env.calls, [], "not dispatched inside the settle window");
  await call.advance(500);
  assert.deepEqual(call.env.calls, [NANP_NSN]);
  await call.advance(5000);
  assert.deepEqual(call.env.calls, [NANP_NSN], "dispatched exactly once");
});

test("AC-5 T-A a chunk just inside the window extends it (no partial dispatch)", async (t) => {
  const call = await startRouteCall(t);
  await call.final("416 555 0123", 100);
  await call.advance(SETTLE_MS - 300);
  await call.final("4", 100);
  await call.advance(SETTLE_MS - 300);
  assert.deepEqual(call.env.calls, [], "the window restarted on the new chunk");
  await call.advance(600);
  assert.deepEqual(call.env.calls, [NANP_NSN + "4"]);
});

test("AC-5 T-A partial number followed by silence yields a clarification, not a silent drop", async (t) => {
  const call = await startRouteCall(t);
  await call.final("416 555", 100);
  await call.advance(SETTLE_MS + 500);
  assert.deepEqual(call.env.calls, []);
  assert.equal(call.env.tts.length, 1, "one clarification is spoken");
  assert.doesNotMatch(call.env.tts[0], NO_FIXED_COUNT);
});

test("AC-5 T-A partial number followed by a no-digit utterance yields a clarification", async (t) => {
  const call = await startRouteCall(t);
  await call.final("416 555", 400);
  await call.final("hello are you there", 400);
  assert.deepEqual(call.env.calls, [], "the partial is not discarded into a normal turn");
  assert.equal(call.env.tts.length, 1);
  assert.doesNotMatch(call.env.tts[0], NO_FIXED_COUNT);
});

test("AC-5 T-A +1 NANP with a complete verified length dispatches without waiting", async (t) => {
  const call = await startRouteCall(t);
  await call.final("+1 416 555 0123", 300);
  assert.deepEqual(call.env.calls, ["+1" + NANP_NSN]);
  await call.advance(SETTLE_MS + 500);
  assert.deepEqual(call.env.calls, ["+1" + NANP_NSN], "exactly once");
});

// ===========================================================================
// AC-6 Context: forbidden sources never change the value (T-A)
// ===========================================================================
test("AC-6 T-A called number, tenant language and tenant region never change the dispatched value", async (t) => {
  const call = await startRouteCall(t, {
    customParameters: { calledNumber: "+234" + "1" + "0000000", to: "+91" + "0000000000", region: "IN" },
    profile: { language_code: "en-IN" },
    region: "NG",
  });
  await call.final(NG_NSN, 100);
  await call.advance(SETTLE_MS + 200);
  assert.deepEqual(call.env.calls, [NG_NSN], "no calling code synthesized from routing, language or region");
});

// ===========================================================================
// AC-7 Stored form (T-B)
// ===========================================================================
const AC7_CASES = [
  { said: NANP_NSN, stored: NANP_NSN },
  { said: "1 416 555 0123", stored: "1" + NANP_NSN },
  { said: "+1 416 555 0123", stored: "+1" + NANP_NSN },
  { said: "+1" + NANP_NSN, stored: "+1" + NANP_NSN },
  { said: "0803 123 4567", stored: NG_NATIONAL },
  { said: "+234 803 123 4567", stored: "+234" + NG_NSN },
  { said: "plus 234 803 123 4567", stored: "+234" + NG_NSN },
  { said: "98765 43210", stored: IN_NSN },
  { said: "+91 98765 43210", stored: "+91" + IN_NSN },
];

for (const c of AC7_CASES) {
  test(`AC-7 T-B stored form for "${c.said}"`, async (t) => {
    const ctx = loadController(t);
    const { callSid, session } = startControllerCall(ctx, BOOKING);
    await ctx.controller.handleCallerTurn({ callSid, transcript: c.said });
    assert.equal(session.slots.phone, c.stored);
  });
}

// ===========================================================================
// AC-8 Read-back (T-B)
// ===========================================================================
async function phoneConfirmReply(t, phone) {
  const ctx = loadController(t);
  const { callSid } = startControllerCall(ctx, { ...BOOKING, phone }, null);
  const result = await ctx.controller.handleCallerTurn({ callSid, transcript: "did you get my number" });
  return result.replyText;
}

function containsInOrder(text, digits) {
  return digitsOf(text).includes(digits);
}

test("AC-8 T-B read-back of a no-context 10-digit number is complete and not NANP-grouped", async (t) => {
  const reply = await phoneConfirmReply(t, IN_NSN);
  assert.ok(containsInOrder(reply, IN_NSN), reply);
  assert.doesNotMatch(reply, /\b987 654 3210\b/, "no 3-3-4 grouping without calling code 1");
});

test("AC-8 T-B read-back of NG national keeps the trunk 0 and every digit", async (t) => {
  const reply = await phoneConfirmReply(t, NG_NATIONAL);
  assert.ok(containsInOrder(reply, NG_NATIONAL), reply);
  assert.doesNotMatch(reply, /\b080 312 3456\b/);
});

test("AC-8 T-B read-back of +1 uses NANP grouping and says plus", async (t) => {
  const reply = await phoneConfirmReply(t, "+1" + NANP_NSN);
  assert.match(reply, /plus 1\b/i);
  assert.match(reply, /416 555 0123/);
});

test("AC-8 T-B read-back of +234 says plus and keeps every digit", async (t) => {
  const reply = await phoneConfirmReply(t, "+234" + NG_NSN);
  assert.match(reply, /plus 234\b/i);
  assert.ok(containsInOrder(reply, "234" + NG_NSN), reply);
});

test("AC-8 T-B composer confirmation prompt renders the phone deterministically", async (t) => {
  const ctx = loadController(t, {
    schema: { extraRequired: ["special_requests"] },
    composerReply: "Thanks.",
  });
  const { callSid } = startControllerCall(ctx, { ...BOOKING, phone: "+234" + NG_NSN }, "special_requests");
  await ctx.controller.handleCallerTurn({ callSid, transcript: "nothing else" });
  assert.ok(ctx.env.prompts.length >= 1, "composer was reached");
  const payload = JSON.parse(ctx.env.prompts.at(-1).messages[1].content);
  assert.match(payload.confirmation_prompt, /contact number plus 234, 803 123 4567/);
});

// ===========================================================================
// AC-9 120-character guard (T-B)
// ===========================================================================
test("AC-9 T-B a long composed confirmation never ends mid-number", async (t) => {
  const longReply =
    "Thank you Alex, I have a table for two tomorrow at seven in the evening, and your contact number is plus 234, 803 123 4567. Is that right?";
  // Lineage B reconciliation (ACA-CM-001): lineage B never speaks a
  // confirmation while a required slot is missing (confirmationBlocked replaces
  // the reply with the missing-slot question), so the turn must fill the last
  // required slot to reach the real confirmation boundary. The composer still
  // returns the long reply, and the assertion below is unchanged.
  const ctx = loadController(t, {
    schema: { extraRequired: ["special_requests"] },
    composerReply: longReply,
    extraction: { intent: "reservation", slots: { special_requests: "none" } },
  });
  const { callSid } = startControllerCall(ctx, { ...BOOKING, phone: "+234" + NG_NSN }, "special_requests");
  const result = await ctx.controller.handleCallerTurn({ callSid, transcript: "nothing else" });
  const reply = result.replyText;
  assert.equal(result.replyType, "confirmation", "the turn reaches the confirmation boundary");
  assert.ok(reply.length > 120, "the confirmation exceeds the 120-character reply limit");
  const fullDigits = "234" + NG_NSN;
  const replyDigits = digitsOf(reply.replace(/\b(seven|two)\b/g, ""));
  assert.ok(
    replyDigits.includes(fullDigits),
    `reply must preserve the full callback number: ${reply}`
  );
});

// ===========================================================================
// AC-10 Live merge (split)
// ===========================================================================
test("AC-10(a) T-B engine: a fragment does not replace a complete number", async (t) => {
  const { engine, schema } = loadController(t);
  const state = engine.computeWorkflowState({
    clusterSchema: schema,
    session: { active_intent: "reservation", slots: { ...BOOKING, phone: "+234" + NG_NSN } },
    extraction: { intent: "reservation", slot_updates: { phone: "4567" } },
  });
  assert.equal(state.slots.phone, "+234" + NG_NSN);
});

test("AC-10(a) T-B engine: a full corrected number in slot_corrections replaces it", async (t) => {
  const { engine, schema } = loadController(t);
  const state = engine.computeWorkflowState({
    clusterSchema: schema,
    session: { active_intent: "reservation", slots: { ...BOOKING, phone: NANP_NSN } },
    extraction: { intent: "reservation", slot_corrections: { phone: NANP_ALT } },
  });
  assert.equal(state.slots.phone, NANP_ALT);
});

test("AC-10(a) T-B engine: an incomplete phone does not reach ready_for_confirmation", async (t) => {
  const { engine, schema } = loadController(t);
  const state = engine.computeWorkflowState({
    clusterSchema: schema,
    session: { active_intent: "reservation", slots: { ...BOOKING, phone: "416" + "555" } },
    extraction: { intent: "reservation" },
  });
  assert.equal(state.nextMissingSlot, "phone");
  assert.notEqual(state.workflowStatus, "ready_for_confirmation");
});

test(
  "AC-10(b) T-B handleCallerTurn: a slot_corrections phone replaces the stored number",
  // Reassessed for ACA-CM-001: the PR #178 "expected failure on main" no longer
  // applies; lineage B passes this assertion, so it is enforced (no todo).
  async (t) => {
    const ctx = loadController(t);
    const { callSid, session } = startControllerCall(ctx, BOOKING);
    await ctx.controller.handleCallerTurn({ callSid, transcript: "my number is " + NANP_NSN });
    ctx.env.extraction = { intent: "reservation", slots: {}, slot_corrections: { phone: NANP_ALT } };
    session.lastAskedSlot = "phone";
    await ctx.controller.handleCallerTurn({ callSid, transcript: "sorry, it is " + NANP_ALT });
    assert.equal(session.slots.phone, NANP_ALT);
  }
);

test("AC-10(c) T-B handleCallerTurn: a fragment after a complete number keeps the number (keep on main)", async (t) => {
  const ctx = loadController(t);
  const { callSid, session } = startControllerCall(ctx, BOOKING);
  await ctx.controller.handleCallerTurn({ callSid, transcript: "my number is " + NANP_NSN });
  session.lastAskedSlot = "phone";
  ctx.env.extraction = { intent: "reservation", slots: { phone: "0123" } };
  await ctx.controller.handleCallerTurn({ callSid, transcript: "0123" });
  assert.equal(digitsOf(session.slots.phone), NANP_NSN);
});

// ===========================================================================
// AC-11 Re-prompt text (supplementary static guard; not a T-A substitute)
// ===========================================================================
test("AC-11 static: the phone capture block has no fixed 10-digit cut or wording", () => {
  const source = fs.readFileSync(path.join(ROOT, "src/routes/twilio.js"), "utf8");
  const start = source.indexOf("async function dispatchPendingVoiceTurn()");
  const end = source.indexOf("INCOMPLETE IDENTITY GUARD", start);
  assert.ok(start > 0 && end > start, "phone block located");
  const block = source.slice(start, end);
  assert.doesNotMatch(block, /slice\(0,\s*10\)/);
  assert.doesNotMatch(block, NO_FIXED_COUNT);
});

// ===========================================================================
// AC-12 Privacy per sink
// ===========================================================================
const FIXTURE_RUNS = [NANP_NSN, NG_NSN, IN_NSN, "0123", "4567", "43210", "5550", "1234"];

function sinkOf(record) {
  const first = stringify(record.args[0]);
  const match =
    first.match(/^\[voice\]\[([a-zA-Z_]+)\]/) ||
    first.match(/^\[stt\]\[([a-zA-Z_]+)\]/) ||
    first.match(/\| ([A-Z_]+)$/) ||
    first.match(/\[VOICE DECISION\] \S+ \| (.+)$/);
  if (first.startsWith("[stt]")) return `stt_${match ? match[1] : "other"}`;
  if (first.includes("[VOICE DECISION]")) return `logDecision:${match ? match[1] : "?"}`;
  if (first.includes("[VOICE EVENT]")) return `logEvent:${match ? match[1] : "?"}`;
  if (first.includes("[VOICE ERROR]")) return "logError";
  return match ? match[1] : first.slice(0, 40);
}

function hasFixtureDigits(text) {
  const compact = String(text).replace(/[\s()+-]/g, "");
  return FIXTURE_RUNS.some((run) => compact.includes(run));
}

function sinkSummary(records, debugEvents) {
  const summary = {};
  for (const record of records) {
    const sink = sinkOf(record);
    const text = recordText(record);
    summary[sink] = summary[sink] || { entries: 0, withDigits: 0, maxDigitRun: 0 };
    summary[sink].entries += 1;
    if (hasFixtureDigits(text)) summary[sink].withDigits += 1;
    const runs = String(text).match(/\d+/g) || [];
    summary[sink].maxDigitRun = Math.max(summary[sink].maxDigitRun, ...runs.map((r) => r.length), 0);
  }
  for (const event of debugEvents) {
    const sink = `debug:${event.event}`;
    const text = JSON.stringify(event);
    summary[sink] = summary[sink] || { entries: 0, withDigits: 0, maxDigitRun: 0 };
    summary[sink].entries += 1;
    if (hasFixtureDigits(text.replace(/"ts":"[^"]*"/, ""))) summary[sink].withDigits += 1;
  }
  return summary;
}


test("AC-12 T-A route sinks: no affected sink carries the caller's digits; phone_accumulating uses chars", async (t) => {
  const call = await startRouteCall(t, { reply: "Yes, I have plus 234, 803 123 4567." });
  await call.final("+234 803", 400);
  await call.final("123 4567", 100);
  await call.advance(SETTLE_MS + 200);
  const debugEvents = call.route.getTwilioDebugState().events;
  const summary = sinkSummary(call.records, debugEvents);
  t.diagnostic("AC-12 T-A per-sink summary " + JSON.stringify(summary));

  const accumulating = debugEvents.filter((e) => e.reason === "phone_accumulating");
  assert.ok(accumulating.length >= 1, "phone_accumulating recorded");
  for (const e of accumulating) {
    assert.equal(e.text, undefined, "no text field");
    assert.equal(typeof e.chars, "number", "digit-count metadata only");
  }
  const leaking = Object.entries(summary)
    .filter(([sink, s]) => s.withDigits > 0)
    .map(([sink]) => sink);
  assert.deepEqual(leaking, [], "affected sinks carry no caller digits");
});

test("AC-12 T-B controller sinks: TRANSCRIPT_FINAL and logDecision carry no caller digits", async (t) => {
  const ctx = loadController(t);
  const { callSid } = startControllerCall(ctx, BOOKING);
  ctx.controller.handleTranscriptFinal(callSid, "+234" + NG_NSN);
  await ctx.controller.handleCallerTurn({ callSid, transcript: "+234" + NG_NSN });
  const summary = sinkSummary(ctx.records, []);
  t.diagnostic("AC-12 T-B per-sink summary " + JSON.stringify(summary));
  const leaking = Object.entries(summary)
    .filter(([, s]) => s.withDigits > 0)
    .map(([sink]) => sink);
  assert.deepEqual(leaking, []);
});

// ===========================================================================
// AC-16 Date guard (T-B)
// ===========================================================================
for (const value of ["2026-12-01", "12/01/2026", "7:30"]) {
  test(`AC-16 T-B "${value}" never satisfies phone completeness`, (t) => {
    const { slotEnforcement } = loadController(t);
    assert.equal(slotEnforcement.isPhoneComplete(value), false);
  });
}

test("AC-16 T-B a date earlier in the call is never stored as the phone", async (t) => {
  const ctx = loadController(t);
  const { callSid, session } = startControllerCall(ctx, { ...BOOKING, date: "" }, "date");
  await ctx.controller.handleCallerTurn({ callSid, transcript: "2026-12-01" });
  assert.ok(!digitsOf(session.slots.phone || "").startsWith("20261201"), `phone=${session.slots.phone}`);
  session.lastAskedSlot = "phone";
  await ctx.controller.handleCallerTurn({ callSid, transcript: "my number is " + NANP_NSN });
  assert.equal(session.slots.phone, NANP_NSN);
});

// ===========================================================================
// AC-17 Call lifecycle (T-A)
// ===========================================================================
test("AC-17 T-A stop during an armed settle window: no dispatch and no TTS", async (t) => {
  const call = await startRouteCall(t);
  await call.final("416 555 0123", 100);
  await call.stop();
  await call.advance(SETTLE_MS + 2000);
  assert.deepEqual(call.env.calls, []);
  assert.deepEqual(call.env.tts, []);
});

test("AC-17 T-A socket close during an armed settle window: no dispatch and no TTS", async (t) => {
  const call = await startRouteCall(t);
  await call.final("0803 123 4567", 100);
  await call.close();
  await call.advance(SETTLE_MS + 2000);
  assert.deepEqual(call.env.calls, []);
  assert.deepEqual(call.env.tts, []);
});

// ===========================================================================
// AC-18 Harness isolation
// ===========================================================================
test("AC-18 harness: no .env in the tree and unstubbed I/O modules are refused", (t) => {
  assert.equal(fs.existsSync(path.join(ROOT, ".env")), false, "no .env present");
  installHarness(t, { byRequest: {}, byPath: {} });
  assert.throws(() => require("../src/voice/tenantResolver"), /harness: unstubbed module/);
});

// ===========================================================================
// T-C pure module (lazy require; AC-6 context cases on main)
// ===========================================================================
function policy() {
  return require(POLICY);
}

test("T-C AC-6 verified context yields only a candidate that needs confirmation", () => {
  const { assess } = policy();
  for (const raw of [NG_NSN, NG_NATIONAL]) {
    const a = assess(raw, { callingCode: "234" });
    assert.equal(a.status, "needs_confirmation");
    assert.equal(a.candidateE164, "+234" + NG_NSN);
    assert.equal(a.e164, null, "not stored as E.164 until confirmed");
  }
  const foreign = assess("+91 98765 43210", { callingCode: "234" });
  assert.equal(foreign.e164, "+91" + IN_NSN, "caller's own + form wins over context");
  const none = assess(NG_NSN, null);
  assert.equal(none.e164, null);
  assert.equal(none.candidateE164, null);
  assert.equal(none.digits, NG_NSN);
});

test("T-C assess: verified plans, generic bounds, ceiling and date guard", () => {
  const { assess } = policy();
  assert.deepEqual(
    [assess("+1 416 555 0123").status, assess("+1 416 555 0123").validated, assess("+1 416 555 0123").final],
    ["complete", true, true]
  );
  assert.equal(assess("+1 116 555 0123").validated, false, "NANP NPA must start 2-9");
  assert.equal(assess("+234 803 123 456").status, "incomplete");
  assert.equal(assess("+44 20 7946 0000").validated, false, "unverified plan never validated");
  assert.equal(assess("+44 20 7946 0000").e164, null);
  assert.equal(assess("123456789").status, "incomplete");
  assert.equal(assess("1234567890").status, "complete");
  assert.equal(assess("1234567890").final, false, "no-context numbers wait for the settle window");
  assert.equal(assess("1234567890123456").status, "too_long");
  assert.equal(assess("2026-12-01").status, "not_a_number");
  assert.equal(assess("12/01/2026").status, "not_a_number");
  assert.equal(assess("7:30").status, "not_a_number");
});

test("T-C assess: a row trunk prefix after + is never validated, final or E.164", () => {
  const { assess, toStoredForm } = policy();
  for (const raw of ["+234 0803 123 456", "+234 0803 123 4567", "+91 0 98765 4321", "+91 0 98765 43210"]) {
    const a = assess(raw);
    assert.notEqual(a.status, "complete", raw);
    assert.equal(a.validated, false, raw);
    assert.equal(a.final, false, raw);
    assert.equal(a.e164, null, raw);
  }
  assert.equal(assess("+234 0803").status, "incomplete", "short trunk-led input is still being spoken");
  const failing = assess("+1 141 655 5012");
  assert.equal(failing.status, "ambiguous");
  assert.equal(failing.final, false, "pattern failure waits for the settle window");
  assert.equal(toStoredForm("+234 0803 123 456"), "+234 0803 123 456", "captured as said, not as E.164");
});

test("T-C accumulate: provenance-aware merge, re-dispatch ignored, bounded", () => {
  const { accumulate } = policy();
  let s = accumulate(null, { text: "416", source: "interim", seq: 1 });
  s = accumulate(s, { text: "416 555", source: "final", seq: 2 });
  s = accumulate(s, { text: "416 555", source: "final", seq: 2 });
  s = accumulate(s, { text: "0123", source: "final", seq: 3 });
  assert.equal(s.digits, NANP_NSN);
  let r = accumulate(null, { text: "905", source: "final", seq: 1 });
  r = accumulate(r, { text: "905", source: "final", seq: 2 });
  assert.equal(r.digits, "905905");
  let big = null;
  for (let i = 0; i < 6; i += 1) big = accumulate(big, { text: "1234", source: "final", seq: i + 1 });
  assert.ok(big.digits.length <= 16);
  assert.equal(big.overflow, true);
});

test("T-C renderSpoken and truncation guard", () => {
  const { renderSpoken, truncatePreservingNumbers } = policy();
  assert.equal(renderSpoken("+1" + NANP_NSN), "plus 1, 416 555 0123");
  assert.equal(renderSpoken("+234" + NG_NSN), "plus 234, 803 123 4567");
  assert.equal(digitsOf(renderSpoken(IN_NSN)), IN_NSN);
  assert.equal(digitsOf(renderSpoken("+91" + IN_NSN)), "91" + IN_NSN);
  const cut = truncatePreservingNumbers("Your number is 803 123 4567 thanks", 22);
  assert.ok(!/\d/.test(cut), cut);
});

test("ACA044 concurrent controller sessions retain independent callback slots", async t => {
  const ctx=loadController(t);
  const a=startControllerCall(ctx,BOOKING);
  const b=startControllerCall(ctx,BOOKING);
  assert.notEqual(a.session.tenantId ?? a.session.tenant_id,b.session.tenantId ?? b.session.tenant_id);
  await Promise.all([
    ctx.controller.handleCallerTurn({callSid:a.callSid,transcript:NANP_NSN}),
    ctx.controller.handleCallerTurn({callSid:b.callSid,transcript:NANP_ALT})
  ]);
  assert.equal(a.session.slots.phone,NANP_NSN);
  assert.equal(b.session.slots.phone,NANP_ALT);
  ctx.controller.handleCallEnded(a.callSid);
  assert.equal(ctx.store.getSession(b.callSid).slots.phone,NANP_ALT);
});
