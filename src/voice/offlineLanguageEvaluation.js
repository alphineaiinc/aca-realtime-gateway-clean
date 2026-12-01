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

  // Accept synthetic extraction data only. This evaluator has no inference, storage or dispatch adapter.
  return function evaluate(input = {}) {
    if (input.tenantId !== tenantId || input.sessionId !== sessionId) return { status: "denied" };
    const outcome = (status, detail = {}) => ({ status, locale: policy.tag, ...detail });
    if (input.requestedLocale !== undefined && classifyVoiceLocale(input.requestedLocale).tag !== policy.tag) {
      return outcome("clarify_language");
    }
    const text = typeof input.transcript === "string" && input.transcript.length <= 4000 ? input.transcript.trim() : "";
    if (!text || input.uncertain === true) return outcome("clarify");
    if (awaitingConfirmation) {
      if (/^no[.!]?$/i.test(text)) {
        awaitingConfirmation = false;
        session = { active_intent: null, slots: {} };
        return outcome("declined");
      }
      if (!/^yes[.!]?$/i.test(text)) return outcome("clarify_confirmation");
      awaitingConfirmation = false;
      session = { active_intent: null, slots: {} };
      return outcome("confirmed_fixture");
    }
    const extraction = input.extraction;
    if (!extraction || !Number.isFinite(extraction.intent_confidence) || extraction.intent_confidence < 0.8 ||
        extraction.intent_confidence > 1) return outcome("clarify");
    if (extraction.handoff_required === true) return outcome("staff_review");
    if (extraction.intent && !clusterSchema.intents.some(intent => intent.intent === extraction.intent)) {
      return outcome("clarify");
    }
    const state = computeWorkflowState({ clusterSchema, session, extraction });
    if (!state.intent) return outcome("clarify");
    session = { active_intent: state.intent, slots: structuredClone(state.slots) };
    awaitingConfirmation = state.confirmationPending;
    return outcome(awaitingConfirmation ? "review_details" : "collect_details", {
      intent: state.intent, missing: state.nextMissingSlot || null, slots: structuredClone(state.slots),
    });
  };
}

module.exports = { createOfflineLanguageEvaluation };
