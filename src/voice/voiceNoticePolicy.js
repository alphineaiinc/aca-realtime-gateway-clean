"use strict";
const crypto = require("node:crypto");
// Operator-provisioned, approved notice only. No default wording or bypass flag.
function readNoticePolicy(env) {
  try {
    const version = env.ACA_VOICE_NOTICE_VERSION;
    const raw = env.ACA_VOICE_NOTICE_TEXT_BY_LANGUAGE;
    if (typeof version !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(version) ||
        typeof raw !== "string" || raw.length > 16384) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") return null;
    const entries = Object.entries(parsed).sort(([a],[b]) => a.localeCompare(b, "en"));
    if (!entries.length || entries.length > 32 || entries.some(([lang, value]) =>
      !/^[a-z]{2,3}-[A-Z]{2}$/.test(lang) || typeof value !== "string" ||
      !value.trim() || value.length > 1000 || /[<>\u0000-\u001f\u007f]/.test(value))) return null;
    const digest = crypto.createHash("sha256").update(JSON.stringify([version, entries])).digest("hex");
    const texts = new Map(entries);
    return Object.freeze({ digest, textFor: lang => texts.get(lang) || null });
  } catch { return null; }
}
function noticeBoundHash(token, policy) {
  return crypto.createHash("sha256").update("aca-notice-grant-v1\0").update(policy.digest).update("\0").update(token).digest("hex");
}
// Bind the issued random capability to the language selected before Connect.
// The database hash authenticates the whole capability; the language tag is
// a binding check, not an independent authentication mechanism.
function languageTag(random, language) {
  return crypto.createHash("sha256").update("aca-notice-language-v1").update(random)
    .update(language).digest().subarray(0, 8);
}
function issueNoticeToken(language) {
  const random = crypto.randomBytes(24);
  return Buffer.concat([random, languageTag(random, language)]).toString("base64url");
}
function matchesNoticeLanguage(token, language) {
  if (typeof language !== "string") return false;
  const bytes = Buffer.from(token, "base64url");
  return bytes.length === 32 && crypto.timingSafeEqual(bytes.subarray(24), languageTag(bytes.subarray(0, 24), language));
}
module.exports = { readNoticePolicy, noticeBoundHash, issueNoticeToken, matchesNoticeLanguage };
