"use strict";
const { createHash, verify, createPublicKey } = require("node:crypto");
const deny = () => Object.assign(new Error("Partner onboarding denied"), { code: "PARTNER_ONBOARDING_DENIED" });
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const validId = x => typeof x === "string" && /^[0-9a-f]{32}$/.test(x);
const validHash = x => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const RECONCILIATION_TIMEOUT_MS = 2000;
async function reconcile(pool, args, registrationId) {
  let client, timer, timedOut = false;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve(null);
    }, RECONCILIATION_TIMEOUT_MS);
  });
  const read = async () => {
    const connection = await pool.connect();
    if (timedOut) {
      connection.release(true);
      return null;
    }
    client = connection;
    const result = await client.query(
      "SELECT * FROM public.aca087_inactive_receipt($1,$2,$3,$4,$5,$6,$7,$8)",
      [...args, registrationId]
    );
    const row = result.rows[0];
    return result.rows.length === 1 && row.status === "inactive" &&
      String(row.registration_id) === String(registrationId) ? row : null;
  };
  try {
    return await Promise.race([read(), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (client) client.release(timedOut ? true : undefined);
  }
}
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
    const args = [g.id, g.tenantId, g.subject, g.kind, agreement.version, agreement.digest, digest(bytes)];
    const client = await pool.connect();
    let registrationId;
    let commitAttempted = false;
    let discardConnection = false;
    let released = false;
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "SELECT * FROM public.aca087_register_inactive($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [...args, g.expiresAt, claims.exp]
      );
      if (result.rows.length !== 1 || result.rows[0].status !== "inactive" ||
          result.rows[0].registration_id == null) throw deny();
      registrationId = result.rows[0].registration_id;
      commitAttempted = true;
      await client.query("COMMIT");
      commitAttempted = false;
      return { registrationId, status: "inactive" };
    } catch {
      if (commitAttempted) {
        // Never retry a write after an uncertain commit. A fresh read may prove success only.
        released = true;
        client.release(true);
        const confirmed = await reconcile(pool, args, registrationId);
        if (confirmed) return { registrationId, status: "inactive" };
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
