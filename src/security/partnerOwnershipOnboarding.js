"use strict";

const { verifyBusinessToken } = require("./verifiedBusinessMiddleware");
const { evaluateOwnership } = require("../auth/offlineOwnershipPolicy");

const denied = reason => ({ ok: false, reason, issuanceEnabled: false });

// Offline entry point. The trusted caller supplies a local transaction runner
// and the verification key. No HTTP mount or credential issuer uses this entry point.
async function recordPartnerOwnership({ transact, token, secret, acceptance }) {
  let claims;
  try {
    claims = verifyBusinessToken(token, secret);
    if (!Number.isSafeInteger(claims.exp)) return denied("identity_required");
  } catch {
    return denied("identity_required");
  }

  if (acceptance?.explicit !== true || typeof acceptance.version !== "string" ||
      typeof acceptance.digest !== "string" || !/^[0-9a-f]{64}$/.test(acceptance.digest)) {
    return denied("explicit_agreement_required");
  }

  const identity = { tenantId: claims.tenant_id, subject: claims.sub };
  const submitted = { ...identity, explicit: true, version: acceptance.version, digest: acceptance.digest };

  return transact(async query => {
    const { rows: [binding] } = await query(
      `SELECT a.agreement_version, a.agreement_digest, a.expires_at, a.revoked,
              g.adopted, g.agreement_text
       FROM public.aca_partner_ownership_approvals a
       JOIN public.aca_business_identities i ON (i.tenant_id, i.email) = (a.tenant_id, a.subject)
       JOIN public.aca_partner_agreement_versions g
         ON (g.version, g.agreement_digest) = (a.agreement_version, a.agreement_digest)
       WHERE a.tenant_id = $1 AND a.subject = $2 AND i.is_active
       FOR NO KEY UPDATE OF a, i`,
      [identity.tenantId, identity.subject]
    );
    if (!binding) return denied("ownership_approval_unavailable");

    const { rows: [{ now }] } = await query("SELECT clock_timestamp() AS now");
    const at = new Date(now).getTime();
    if (claims.exp * 1000 <= at) return denied("identity_required");

    const { eligible } = evaluateOwnership({
      identity,
      approval: {
        ...identity, revoked: binding.revoked, expiresAt: new Date(binding.expires_at).getTime(),
        agreementVersion: binding.agreement_version, agreementDigest: binding.agreement_digest,
      },
      agreement: {
        adopted: binding.adopted, version: binding.agreement_version,
        digest: binding.agreement_digest, text: binding.agreement_text,
      },
      acceptance: submitted,
      now: at,
    });
    if (!eligible) return denied("ownership_or_agreement_denied");

    const result = await query(
      `INSERT INTO public.aca_partner_ownership_acceptances
         (tenant_id, subject, agreement_version, agreement_digest, explicit, accepted_at)
       VALUES ($1, $2, $3, $4, TRUE, $5)
       ON CONFLICT DO NOTHING
       RETURNING tenant_id`,
      [identity.tenantId, identity.subject, binding.agreement_version, binding.agreement_digest, now]
    );
    if (result.rows.length === 0) return denied("ownership_conflict");

    const ownership = await query(
      `INSERT INTO public.aca_partner_ownership (tenant_id, subject)
       VALUES ($1, $2) RETURNING tenant_id`,
      [identity.tenantId, identity.subject]
    );
    if (ownership.rows.length !== 1) throw new Error("PARTNER_OWNERSHIP_NOT_PERSISTED");

    return { ok: true, status: "ownership_recorded", issuanceEnabled: false };
  });
}

module.exports = { recordPartnerOwnership };
