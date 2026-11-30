"use strict";

const express = require("express");
const path = require("node:path");
const fs = require("node:fs");
const { verifiedBusiness } = require("../security/verifiedBusinessMiddleware");

const router = express.Router();
const configDir = path.resolve(__dirname, "../../config");
const countryList = value => Array.isArray(value) &&
  value.every(code => typeof code === "string" && /^[A-Z]{2}$/.test(code));

function loadPolicy() {
  try {
    const policy = JSON.parse(fs.readFileSync(path.join(configDir, "partnerPolicy.json"), "utf8"));
    if (typeof policy.global_mode !== "boolean" ||
        typeof policy.auto_allow_language_regions !== "boolean" ||
        !countryList(policy.restricted_countries) ||
        (policy.allowed_countries !== undefined && !countryList(policy.allowed_countries)) ||
        (!policy.global_mode && !policy.auto_allow_language_regions && !countryList(policy.allowed_countries))) {
      return null;
    }

    let languages = {};
    if (policy.auto_allow_language_regions) {
      languages = JSON.parse(fs.readFileSync(path.join(configDir, "languageRegistry.json"), "utf8")).languages;
      if (!languages || typeof languages !== "object" || Array.isArray(languages)) return null;
    }
    return { policy, languageCount: Object.keys(languages).length };
  } catch {
    return null;
  }
}

function requirePolicy(req, res, next) {
  res.set("Cache-Control", "no-store");
  req.partnerPolicy = loadPolicy();
  if (!req.partnerPolicy) {
    return res.status(503).json({ ok: false, error: "partner_policy_unavailable" });
  }
  return next();
}

router.post("/register", requirePolicy, verifiedBusiness, (_req, res) => {
  // Business membership does not establish partner ownership or agreement acceptance.
  return res.status(503).json({
    ok: false,
    error: "partner_onboarding_authority_unavailable",
    prerequisites: [
      "verified business identity and tenant bound to approved partner ownership",
      "explicit acceptance of the adopted partner agreement version bound to that identity and tenant",
    ],
  });
});

router.get("/policies", requirePolicy, (req, res) => {
  const { policy, languageCount } = req.partnerPolicy;
  res.json({
    ok: true,
    global_mode: policy.global_mode,
    restricted_countries: policy.restricted_countries,
    supported_languages: languageCount,
  });
});

module.exports = router;
