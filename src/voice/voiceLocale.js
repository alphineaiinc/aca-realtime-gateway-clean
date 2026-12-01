"use strict";
const { canonicalLocale, loadRegistry } = require("../brain/utils/langLoader");

const { languages, voiceEvaluationOnly } = loadRegistry();
// Preserve configured speech paths separately from catalogue membership.
// This list admits the existing operational code paths. It is not an acoustic certification.
const recognitionLocales = new Set(["en-US", "en-CA", "en-GB", "fr-CA"]);
const synthesisLocales = new Set(["en-US", "en-CA", "en-GB", "en-IN", "ta-IN", "fr-FR", "fr-CA", "es-ES", "hi-IN"]);
const offlineLocales = new Set(["en-NG", "pcm-NG"]);

function classifyVoiceLocale(value) {
  const locale = canonicalLocale(value);
  if (!locale) return { tag: null, registered: false, evaluationOnly: false, offlineText: false, recognition: false, synthesis: false };
  const tag = locale.toString();
  const languageRegion = locale.region ? [locale.language, locale.region].join("-") : locale.language;
  const evaluationOnly = Object.hasOwn(voiceEvaluationOnly, locale.language) ||
    Object.hasOwn(voiceEvaluationOnly, languageRegion);
  const registered = tag === locale.baseName && Object.hasOwn(languages, tag);
  const admitted = registered && !evaluationOnly;
  return {
    tag, registered, evaluationOnly,
    offlineText: registered && offlineLocales.has(tag),
    recognition: admitted && recognitionLocales.has(tag),
    synthesis: admitted && synthesisLocales.has(tag),
  };
}

function isEvaluationOnlyVoiceLocale(value) {
  return classifyVoiceLocale(value).evaluationOnly;
}

function requireVoiceCapability(value, capability) {
  const locale = classifyVoiceLocale(value);
  if (capability === "recognition" ? !locale.recognition : capability !== "synthesis" || !locale.synthesis) {
    throw Error("VOICE_LOCALE_UNVERIFIED");
  }
  return locale.tag;
}

module.exports = { classifyVoiceLocale, isEvaluationOnlyVoiceLocale, requireVoiceCapability };
