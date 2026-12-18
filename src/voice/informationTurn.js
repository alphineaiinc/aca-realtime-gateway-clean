"use strict";

const catalogs = new Map([["en", require("./locales/en.json")]]);
function catalogFor(locale) {
  return catalogs.get(String(locale || "").toLowerCase().split(/[-_]/)[0]);
}

// Only a complete, standalone question may bypass the active workflow.
// A name in speech or a stream parameter is never a trusted business profile.
function informationTurn(text, locale) {
  const catalog = catalogFor(locale);
  if (!catalog) return null;
  const normalized = String(text || "").toLowerCase().replace(/[.,?!;:—-]+/g, " ").replace(/\s+/g, " ").trim();
  for (const key of ["hours", "identity", "services", "line"]) {
    const expression = new RegExp(catalog.opening + catalog[key] + "$", "u");
    if (expression.test(normalized)) return catalog.responses[key];
  }
  return null;
}

module.exports = { informationTurn };
