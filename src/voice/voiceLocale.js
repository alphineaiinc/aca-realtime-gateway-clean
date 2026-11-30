"use strict";

const { voiceEvaluationOnly } = require("../../config/languageRegistry.json");

function isEvaluationOnlyVoiceLocale(value) {
  try {
    const locale = new Intl.Locale(value);
    const regionTag = locale.region ? [locale.language, locale.region].join("-") : locale.language;
    return Object.hasOwn(voiceEvaluationOnly, locale.language) || Object.hasOwn(voiceEvaluationOnly, regionTag);
  } catch {
    return false;
  }
}

module.exports = { isEvaluationOnlyVoiceLocale };
