"use strict";
const fs = require("node:fs");
const path = require("node:path");

const registryPath = path.join(__dirname, "../../../config/languageRegistry.json");
const empty = Object.freeze(Object.create(null));

function canonicalLocale(value) {
  if (typeof value !== "string" || value.length > 100) return null;
  try { return new Intl.Locale(value); } catch { return null; }
}

function readEntries(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("INVALID_LANGUAGE_REGISTRY");
  const entries = Object.create(null);
  for (const [tag, label] of Object.entries(input)) {
    const locale = canonicalLocale(tag);
    if (!locale || locale.baseName !== locale.toString() || typeof label !== "string" ||
        !label.trim() || label.length > 250) throw Error("INVALID_LANGUAGE_REGISTRY");
    entries[tag] = label;
  }
  return Object.freeze(entries);
}

function parseRegistry(raw) {
  const data = JSON.parse(raw);
  const languages = readEntries(data?.languages);
  const voiceEvaluationOnly = readEntries(data?.voiceEvaluationOnly);
  if (!Object.hasOwn(languages, "en-NG") || !Object.hasOwn(languages, "pcm-NG") ||
      !Object.hasOwn(voiceEvaluationOnly, "en-NG") || !Object.hasOwn(voiceEvaluationOnly, "pcm")) {
    throw Error("INVALID_LANGUAGE_REGISTRY");
  }
  return Object.freeze({ languages, voiceEvaluationOnly });
}

function loadRegistry() {
  try {
    return parseRegistry(fs.readFileSync(registryPath, "utf8"));
  } catch {
    return Object.freeze({ languages: empty, voiceEvaluationOnly: empty });
  }
}

function loadLanguages() {
  return loadRegistry().languages;
}

// Existing callers may check an existing code. Additions require a reviewed source change.
function registerLanguage(code) {
  const locale = canonicalLocale(code);
  if (!locale || locale.baseName !== locale.toString()) throw Error("INVALID_LOCALE");
  if (Object.hasOwn(loadLanguages(), locale.baseName)) return false;
  throw Error("LANGUAGE_REGISTRY_READ_ONLY");
}

module.exports = { canonicalLocale, parseRegistry, loadRegistry, loadLanguages, registerLanguage };
