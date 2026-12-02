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
    if (input.uncertain === true) {
      // Uncertain changes must not leave an older review available for affirmation.
      if (awaitingConfirmation && extraction != null && (!plain(extraction) ||
          (extraction.intent != null && extraction.intent !== session.active_intent) ||
          !emptyMap(extraction.slot_corrections) || !emptyMap(extraction.slot_updates) || !emptyMap(extraction.slots))) reset();
      return outcome("clarify");
    }
    const advance = data => {
      const state = computeWorkflowState({ clusterSchema, session, extraction: data });
      if (!state.intent) return outcome("clarify");
      session = { active_intent: state.intent, slots: structuredClone(state.slots) };
      // The shared engine also uses slot names for temporal completeness. Apply
      // the declared types here so differently named required fields cannot pass
      // the offline review on an impossible date or invalid numeric value.
      const intent = clusterSchema.intents.find(i => i.intent === state.intent);
      const typedMissing = intent?.required_slots.find(key => {
        const type = clusterSchema.slot_definitions?.[key]?.type, value = state.slots[key];
        if (type === "date" || type === "time") return !require("./temporalSlotPolicy").temporalSlotValid(type, value);
        if (type === "integer") return !Number.isSafeInteger(value);
        if (type === "number") return !Number.isFinite(value);
        return false;
      });
      const missing = state.nextMissingSlot || typedMissing || null;
      awaitingConfirmation = state.confirmationPending && !missing;
      return outcome(awaitingConfirmation ? "review_details" : "collect_details", {
        intent: state.intent, missing, slots: structuredClone(state.slots),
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
