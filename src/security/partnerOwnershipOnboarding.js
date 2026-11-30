"use strict";

const { verifyBusinessToken } = require("./verifiedBusinessMiddleware");

const denied = reason => ({ ok: false, reason, issuanceEnabled: false });
const databaseDenials = new Set([
  "identity_required", "explicit_agreement_required", "ownership_approval_unavailable",
  "ownership_or_agreement_denied", "ownership_conflict",
]);

// Trusted offline adapter only. Its database role can execute the ownership
// function but cannot write its tables or control approval data directly.
async function recordPartnerOwnership({ transact, token, secret, acceptance }) {
  let claims;
  try {
    claims = verifyBusinessToken(token, secret);
    if (!Number.isSafeInteger(claims.exp)) return denied("identity_required");
  } catch {
    return denied("identity_required");
  }

  if (acceptance?.explicit !== true || typeof acceptance.version !== "string" ||
      typeof acceptance.digest !== "string" || !/^[a-f0-9]{64}$/.test(acceptance.digest)) {
    return denied("explicit_agreement_required");
  }

  const result = await transact(async query => {
    const { rows: [{ outcome }] } = await query(
      "SELECT public.aca_record_partner_ownership($1, $2, $3, $4, $5, $6) AS outcome",
      [claims.tenant_id, claims.sub, claims.exp, acceptance.version, acceptance.digest, true]
    );
    return outcome;
  });
  if (result === "ownership_recorded") return { ok: true, status: result, issuanceEnabled: false };
  if (databaseDenials.has(result)) return denied(result);
  throw new Error("UNEXPECTED_PARTNER_OWNERSHIP_OUTCOME");
}

module.exports = { recordPartnerOwnership };
