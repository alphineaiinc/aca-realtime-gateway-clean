"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { readFileSync } = require("node:fs"), { join } = require("node:path"), { compileFunction } = require("node:vm");
// Execute the actual evaluator; dependency fixtures isolate confirmation control flow.
const source = readFileSync(join(__dirname, "../src/voice/offlineLanguageEvaluation.js"), "utf8");
function fixture(locale = "pcm-NG") {
  const schema = { intents: [
    { intent: "appointment", required_slots: ["time", "place"], optional_slots: [], confirmation_slots: ["time", "place"] },
    { intent: "enquiry", required_slots: ["topic"], optional_slots: [], confirmation_slots: ["topic"] },
  ] };
  const calls = [];
  const deps = {
    "./voiceLocale": { classifyVoiceLocale: tag => ({ tag, offlineText: ["pcm-NG", "en-NG"].includes(tag), evaluationOnly: ["pcm-NG", "en-NG"].includes(tag), recognition: false, synthesis: false }) },
    "./clusterSchemaLoader": { validateWorkflowSchema: x => x },
    "./workflowStateEngine": { computeWorkflowState: ({ clusterSchema, session, extraction }) => {
      calls.push(structuredClone({ session, extraction }));
      const intent = extraction.intent || session.active_intent;
      const slots = { ...session.slots, ...extraction.slot_updates, ...extraction.slot_corrections };
      const nextMissingSlot = clusterSchema.intents.find(i => i.intent === intent)?.required_slots.find(k => !slots[k]) || null;
      return { intent, slots, nextMissingSlot, confirmationPending: !!intent && !nextMissingSlot };
    } },
  };
  const mod = { exports: {} };
  compileFunction(source, ["require", "module"])(name => { assert.ok(Object.hasOwn(deps, name), name); return deps[name]; }, mod);
  const evaluate = mod.exports.createOfflineLanguageEvaluation({ tenantId: 7, sessionId: "synthetic", locale, schema });
  const turn = (transcript, extraction, extra = {}) => evaluate({ tenantId: 7, sessionId: "synthetic", transcript, extraction, ...extra });
  const begin = () => assert.equal(turn("I wan book", { intent: "appointment", intent_confidence: 0.95, slot_updates: { time: "10:00", place: "Ikeja" } }).status, "review_details");
  return { turn, begin, calls };
}
const correction = (slot_corrections, more = {}) => ({ intent: "appointment", intent_confidence: 0.95, slot_corrections, ...more });
test("pending handoff takes precedence over affirmation and invalidates stale confirmation", () => {
  const f = fixture(); f.begin();
  assert.equal(f.turn("Yes", { handoff_required: true, intent_confidence: 0.2 }).status, "staff_review");
  assert.equal(f.turn("Yes").status, "clarify"); assert.equal(f.calls.length, 1);
});
test("pending explicit correction recomputes details and requires a fresh confirmation", () => {
  const f = fixture(); f.begin();
  const r = f.turn("Make e be eleven", correction({ time: "11:00" }));
  assert.equal(r.status, "review_details"); assert.equal(r.slots.time, "11:00"); assert.equal(r.slots.place, "Ikeja");
  assert.equal(f.turn("Yes").status, "confirmed_fixture"); assert.equal(f.turn("Yes").status, "clarify");
});
test("affirmation with explicit correction never confirms the old review", () => {
  const f = fixture("en-NG"); f.begin();
  assert.equal(f.turn("Yes", correction({ time: "12:00" })).status, "review_details");
  assert.equal(f.calls.at(-1).extraction.slot_corrections.time, "12:00");
  assert.equal(f.turn("Yes").status, "confirmed_fixture");
});
test("invalid or low confidence correction invalidates the pending review", () => {
  for (const e of [correction({ time: "11:00" }, { intent_confidence: 0.4 }), correction({ topic: "foreign slot" }), correction(["bad"]), correction({ time: "11:00" }, { slot_updates: { place: "other" } })]) {
    const f = fixture(); f.begin(); assert.equal(f.turn("Yes", e).status, "clarify");
    assert.equal(f.turn("Yes").status, "clarify"); assert.equal(f.calls.length, 1);
  }
});
test("affirmation carrying a conflicting intent or unreviewed updates cannot confirm", () => {
  for (const e of [{ intent: "enquiry", intent_confidence: 0.95 }, { intent: "unknown", intent_confidence: 0.95 }, { intent: "appointment", intent_confidence: 0.95, slot_updates: { time: "11:00" } }]) {
    const f = fixture(); f.begin(); assert.equal(f.turn("Yes", e).status, "clarify");
    assert.equal(f.turn("Yes").status, "clarify"); assert.equal(f.calls.length, 1);
  }
});
test("correction clearing a required detail returns collection rather than confirmation", () => {
  const f = fixture(); f.begin(); const r = f.turn("Time no sure", correction({ time: null }));
  assert.equal(r.status, "collect_details"); assert.equal(r.missing, "time");
  assert.equal(f.turn("Yes").status, "clarify");
});
test("foreign session and locale cannot use new correction or handoff path", () => {
  const f = fixture(); f.begin();
  assert.equal(f.turn("Yes", { handoff_required: true }, { sessionId: "foreign" }).status, "denied");
  assert.equal(f.turn("Yes", correction({ time: "11:00" }), { requestedLocale: "en-NG" }).status, "clarify_language");
  const r = f.turn("Make e be eleven", correction({ time: "11:00" }));
  assert.equal(r.status, "review_details"); assert.equal(r.slots.time, "11:00");
});
