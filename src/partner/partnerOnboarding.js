"use strict";
const { createHash, verify, createPublicKey } = require("node:crypto");
const deny = () => Object.assign(new Error("Partner onboarding denied"), { code: "PARTNER_ONBOARDING_DENIED" });
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const validId = x => typeof x === "string" && /^[0-9a-f]{32}$/.test(x);
const validHash = x => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const MAX_APPROVAL_SECONDS = 900;
const positive = x => Number.isSafeInteger(x) && x > 0;
const email = x => typeof x === "string" && x.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(x) && x === x.toLowerCase();
function grantBytes(g) {
  if (!g || !validId(g.id) || !positive(g.tenantId) || !email(g.subject) ||
      !["referral", "reseller"].includes(g.kind) || !validHash(g.agreementDigest) ||
      typeof g.agreementVersion !== "string" || !/^\d+(?:\.\d+){0,3}$/.test(g.agreementVersion) ||
      !positive(g.expiresAt)) throw deny();
  return Buffer.from(JSON.stringify(["aca087-owner-grant-v1", g.id, g.tenantId, g.subject,
    g.kind, g.agreementVersion, g.agreementDigest, g.expiresAt]), "utf8");
}
// Unmounted engineering service. No default trust roots, environment activation, or credential issuance.
function createInactiveOnboarding({ pool, verifyBusinessToken, ownerPublicKey, adoptedAgreement }) {
  if (!pool || typeof verifyBusinessToken !== "function" || !ownerPublicKey || !adoptedAgreement) throw deny();
  const key = createPublicKey(ownerPublicKey);
  if (key.asymmetricKeyType !== "ed25519" || !Buffer.isBuffer(adoptedAgreement.bytes) ||
      !validHash(adoptedAgreement.digest) || digest(adoptedAgreement.bytes) !== adoptedAgreement.digest ||
      typeof adoptedAgreement.version !== "string") throw deny();
  const agreement = Object.freeze({ version: adoptedAgreement.version, digest: adoptedAgreement.digest });
  async function registerInactive({ businessToken, grant, signature, acceptance } = {}) {
    let claims, g, bytes;
    try {
      claims = await verifyBusinessToken(businessToken);
      g = Object.freeze({ ...grant }); bytes = grantBytes(g);
      if (!claims || claims.purpose !== "verified_business" || !positive(claims.exp) ||
          claims.sub !== g.subject || claims.tenant_id !== g.tenantId ||
          g.agreementVersion !== agreement.version || g.agreementDigest !== agreement.digest ||
          acceptance?.accepted !== true || acceptance.version !== agreement.version || acceptance.digest !== agreement.digest ||
          typeof signature !== "string" || !/^[0-9a-f]{128}$/.test(signature) ||
          !verify(null, bytes, key, Buffer.from(signature, "hex"))) throw deny();
    } catch { throw deny(); }
    const client = await pool.connect();
    let commitAttempted = false;
    let discardConnection = false;
    let released = false;
    try {
      await client.query("BEGIN");
      const identity = await client.query("SELECT email FROM public.aca_business_identities WHERE email=$1 AND tenant_id=$2 AND is_active FOR UPDATE", [g.subject, g.tenantId]);
      if (identity.rows.length !== 1) throw deny();
      const approval = await client.query("SELECT grant_id FROM public.aca_partner_owner_approvals WHERE grant_id=$1 AND grant_digest=$2 AND revoked_at IS NULL AND consumed_at IS NULL AND expires_at=to_timestamp($3) AND issued_at <= clock_timestamp() FOR UPDATE", [g.id, digest(bytes), g.expiresAt]);
      if (approval.rows.length !== 1) throw deny();
      // Database clock after lock acquisition; caller clocks are not authoritative.
      const consumed = await client.query("UPDATE public.aca_partner_owner_approvals SET consumed_at=clock_timestamp() WHERE grant_id=$1 AND consumed_at IS NULL AND revoked_at IS NULL AND clock_timestamp() < expires_at AND clock_timestamp() < to_timestamp($2) AND clock_timestamp() < to_timestamp($3) AND to_timestamp($2) <= clock_timestamp() + make_interval(secs => $4) RETURNING grant_id", [g.id, g.expiresAt, claims.exp, MAX_APPROVAL_SECONDS]);
      if (consumed.rows.length !== 1) throw deny();
      const result = await client.query("INSERT INTO public.aca_partner_inactive_registrations (tenant_id, subject_email, partner_kind, agreement_version, agreement_digest, grant_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING registration_id, status", [g.tenantId, g.subject, g.kind, agreement.version, agreement.digest, g.id]);
      if (result.rows.length !== 1 || result.rows[0].status !== "inactive") throw deny();
      commitAttempted = true;
      await client.query("COMMIT");
      commitAttempted = false;
      return { registrationId: result.rows[0].registration_id, status: "inactive" };
    } catch {
      if (commitAttempted) {
        // Never retry a write after an uncertain commit. A fresh read may prove success only.
        released = true;
        client.release(true);
        try {
          const confirmed = await pool.query("SELECT r.registration_id, r.status FROM public.aca_partner_inactive_registrations r JOIN public.aca_partner_owner_approvals a ON a.grant_id=r.grant_id WHERE r.grant_id=$1 AND r.tenant_id=$2 AND r.subject_email=$3 AND r.partner_kind=$4 AND r.agreement_version=$5 AND r.agreement_digest=$6 AND a.grant_digest=$7 AND a.consumed_at IS NOT NULL AND r.status=\'inactive\'", [g.id,g.tenantId,g.subject,g.kind,agreement.version,agreement.digest,digest(bytes)]);
          if (confirmed.rows.length === 1) return { registrationId: confirmed.rows[0].registration_id, status: "inactive" };
        } catch { /* absence or unavailable read cannot establish rollback */ }
        throw Object.assign(new Error("Registration outcome unknown; reconcile before retry"), { code: "PARTNER_ONBOARDING_OUTCOME_UNKNOWN", grantId: g.id });
      }
      try { await client.query("ROLLBACK"); } catch { discardConnection = true; }
      throw deny();
    }
    finally { if (!released) client.release(commitAttempted || discardConnection ? true : undefined); }
  }
  return registerInactive;
}
module.exports = { createInactiveOnboarding, grantBytes };
