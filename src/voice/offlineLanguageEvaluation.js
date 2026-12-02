"use strict";
const { classifyVoiceLocale } = require("./voiceLocale");
const { validateWorkflowSchema } = require("./clusterSchemaLoader");
const { computeWorkflowState } = require("./workflowStateEngine");

function createOfflineLanguageEvaluation({ tenantId, sessionId, locale, schema } = {}) {
  const policy = classifyVoiceLocale(locale);
  if (!Number.isSafeInteger(tenantId) || tenantId < 1 || typeof sessionId !== "string" || !sessionId ||
      !policy.offlineText || !policy.evaluationOnly || policy.recognition || policy.synthesis) {
    throw Error("INVALID_OFFLINE_EVALUATION");
  }
  const clusterSchema = validateWorkflowSchema(structuredClone(schema));
  let session = { active_intent: null, slots: {} };
  let awaitingConfirmation = false;

  const reset = () => {
    awaitingConfirmation = false;
    session = { active_intent: null, slots: {} };
  };
  const confident = e => e && Number.isFinite(e.intent_confidence) &&
    e.intent_confidence >= 0.8 && e.intent_confidence <= 1;
  const plain = v => v && Object.getPrototypeOf(v) === Object.prototype &&
    Reflect.ownKeys(v).every(k => typeof k === "string" && Object.hasOwn(Object.getOwnPropertyDescriptor(v, k), "value"));
  const emptyMap = v => v === undefined || v === null || (plain(v) && Object.keys(v).length === 0);

  // Accept synthetic extraction data only. This evaluator has no inference, storage or dispatch adapter.
  return function evaluate(input = {}) {
    if (input.tenantId !== tenantId || input.sessionId !== sessionId) return { status: "denied" };
    const outcome = (status, detail = {}) => ({ status, locale: policy.tag, ...detail });
    if (input.requestedLocale !== undefined && classifyVoiceLocale(input.requestedLocale).tag !== policy.tag) {
      return outcome("clarify_language");
    }
    const text = typeof input.transcript === "string" && input.transcript.length <= 4000 ? input.transcript.trim() : "";
    if (!text) return outcome("clarify");
    const extraction = input.extraction;
    if (extraction?.handoff_required === true) {
      reset();
      return outcome("staff_review");
    }
    if (input.uncertain === true) return outcome("clarify");
    const advance = data => {
      const state = computeWorkflowState({ clusterSchema, session, extraction: data });
      if (!state.intent) return outcome("clarify");
      session = { active_intent: state.intent, slots: structuredClone(state.slots) };
      awaitingConfirmation = state.confirmationPending;
      return outcome(awaitingConfirmation ? "review_details" : "collect_details", {
        intent: state.intent, missing: state.nextMissingSlot || null, slots: structuredClone(state.slots),
      });
    };
    if (awaitingConfirmation) {
      if (/^no[.!]?$/i.test(text)) {
        reset();
        return outcome("declined");
      }
      const affirm = /^yes[.!]?$/i.test(text);
      const invalidate = () => { reset(); return outcome("clarify"); };
      if (extraction != null) {
        if (!plain(extraction)) return invalidate();
        if (extraction.intent != null && extraction.intent !== session.active_intent) return invalidate();
        const changes = extraction.slot_corrections;
        if (!emptyMap(changes)) {
          const intent = clusterSchema.intents.find(i => i.intent === session.active_intent);
          const allowed = new Set([...(intent?.required_slots || []), ...(intent?.optional_slots || [])]);
          if (!confident(extraction) || !plain(changes) || !emptyMap(extraction.slot_updates) || !emptyMap(extraction.slots) ||
              Object.entries(changes).some(([k,v]) => !allowed.has(k) || !(v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v))))) return invalidate();
          // A correction never consumes affirmation of the previous review.
          awaitingConfirmation = false;
          try {
            return advance({ intent: session.active_intent, intent_confidence: extraction.intent_confidence, slot_corrections: structuredClone(changes) });
          } catch (error) { reset(); throw error; }
        }
        // Ordinary extraction during an ambiguous response is not a correction. An affirmative
        // turn carrying unreviewed updates or low confidence cannot consume the prior review.
        if (affirm && (!confident(extraction) || !emptyMap(extraction.slot_updates) || !emptyMap(extraction.slots))) return invalidate();
      }
      if (!affirm) return outcome("clarify_confirmation");
      reset();
      return outcome("confirmed_fixture");
    }
    if (!confident(extraction)) return outcome("clarify");
    if (extraction.intent && !clusterSchema.intents.some(intent => intent.intent === extraction.intent)) {
      return outcome("clarify");
    }
    return advance(extraction);
  };
}

module.exports = { createOfflineLanguageEvaluation };
