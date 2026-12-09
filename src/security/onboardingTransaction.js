'use strict';

// Transactional, single-use challenge consumption. The caller supplies a
// dedicated PostgreSQL client and an authorization/provisioning callback.
const { verifyChallenge, normalizeEmail, normalizeBusinessName, PURPOSE } = require('./onboardingChallenge');

async function consumeChallengeAndProvision({
  client, token, email, businessName, now, provision,
}) {
  if (!client || typeof client.query !== 'function' || typeof provision !== 'function') {
    throw new TypeError('A database client and provisioning callback are required');
  }
  const normalizedEmail = normalizeEmail(email);
  const normalizedBusinessName = normalizeBusinessName(businessName);
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
      (now !== undefined && (!Number.isSafeInteger(now) || now < 0))) {
    return { ok: false, reason: 'invalid_or_expired' };
  }
  const { createHash } = require('node:crypto');
  const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;
    // Evaluate the expiry after acquiring the row lock. Time spent waiting for
    // another transaction must count against the validity of the challenge.
    const claimed = await client.query(
      `WITH locked AS MATERIALIZED (
         SELECT token_hash FROM public.onboarding_challenges
         WHERE token_hash = $1 AND purpose = $3 AND email = $4 AND business_name = $5
           AND consumed_at IS NULL
         FOR UPDATE
       ), claim_time AS MATERIALIZED (
         SELECT token_hash, COALESCE(to_timestamp($2::double precision / 1000), clock_timestamp()) AS claimed_at
         FROM locked
       )
       UPDATE public.onboarding_challenges AS challenge
       SET consumed_at = claim_time.claimed_at
       FROM claim_time
       WHERE challenge.token_hash = claim_time.token_hash AND challenge.expires_at > claim_time.claimed_at
       RETURNING challenge.token_hash, challenge.purpose, challenge.email, challenge.business_name,
                 FLOOR(EXTRACT(EPOCH FROM challenge.expires_at) * 1000)::bigint AS expires_at_ms,
                 FLOOR(EXTRACT(EPOCH FROM claim_time.claimed_at) * 1000)::bigint AS claimed_at_ms,
                 NULL::bigint AS consumed_at_ms`,
      [tokenHash, now ?? null, PURPOSE, normalizedEmail, normalizedBusinessName]
    );
    if (claimed.rowCount !== 1 || claimed.rows.length !== 1 ||
        !verifyChallenge({
          token,
          challenge: {
            tokenHash: claimed.rows[0].token_hash,
            purpose: claimed.rows[0].purpose,
            email: claimed.rows[0].email,
            businessName: claimed.rows[0].business_name,
            expiresAt: Number(claimed.rows[0].expires_at_ms),
            consumedAt: claimed.rows[0].consumed_at_ms,
          },
          email: normalizedEmail,
          businessName: normalizedBusinessName,
          now: now ?? Number(claimed.rows[0].claimed_at_ms),
        })) {
      await client.query('ROLLBACK');
      inTransaction = false;
      return { ok: false, reason: 'invalid_or_expired' };
    }
    // The callback must enforce tenant/business authorization and must use
    // this SAME client for every database operation in the transaction.
    const result = await provision({ client, email: normalizedEmail, businessName: normalizedBusinessName });
    await client.query('COMMIT');
    inTransaction = false;
    return { ok: true, result };
  } catch (error) {
    if (inTransaction) {
      try { await client.query('ROLLBACK'); } catch { /* preserve original failure */ }
    }
    throw error;
  }
}

module.exports = { consumeChallengeAndProvision };
