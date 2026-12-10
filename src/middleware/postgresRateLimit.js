'use strict';
const { createHash } = require('node:crypto');
function createPostgresRateLimiter({ pool, scope, windowMs = 60000, max = 60, publicGlobal = false, ipBased = false }) {
  if (!pool || typeof pool.query !== 'function' || typeof scope !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(scope) || !Number.isSafeInteger(windowMs) || windowMs < 1 || windowMs > 86400000 || !Number.isSafeInteger(max) || max < 1 || max > 1000000 || typeof publicGlobal !== 'boolean' || typeof ipBased !== 'boolean' || (publicGlobal && ipBased)) throw new TypeError('Invalid rate limiter configuration');
  return async function postgresRateLimit(req, res, next) {
    const identity = ipBased === true ? (typeof req.ip === 'string' && req.ip.length > 0 ? ['ip', req.ip] : null) : publicGlobal === true ? ['public-global', scope] : req.auth?.sub != null ? ['user', req.auth.sub]
      : req.auth?.partner_id != null ? ['partner', req.auth.partner_id]
      : req.partner_id != null ? ['partner', req.partner_id]
      : req.user?.partner_id != null ? ['partner', req.user.partner_id]
      : req.user?.role === 'admin' ? ['admin', req.user.sub || 'shared']
      : req.tenant?.tenant_id != null ? ['tenant', req.tenant.tenant_id]
      : req.tenant_id != null ? ['tenant', req.tenant_id] : null;
    if (!identity || !String(identity[1]).length) return res.status(401).json({ ok: false, error: 'Unauthorized' });
    const hash = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    let row;
    try {
      // Checkout has its own pool timeout. Bound the budget statement after dispatch
      // so maintenance contention cannot keep the protected request waiting indefinitely.
      const result = await pool.query({
        text: `INSERT INTO aca_rate_limit_buckets (scope, principal_hash, reset_at, hits)
         VALUES ($1, $2, clock_timestamp() + $3::integer * interval '1 millisecond', 1)
         ON CONFLICT (scope, principal_hash) DO UPDATE SET
           hits = CASE WHEN aca_rate_limit_buckets.reset_at <= clock_timestamp() THEN 1
                       ELSE LEAST(aca_rate_limit_buckets.hits + 1, $4::integer + 1) END,
           reset_at = CASE WHEN aca_rate_limit_buckets.reset_at <= clock_timestamp()
                           THEN clock_timestamp() + $3::integer * interval '1 millisecond'
                           ELSE aca_rate_limit_buckets.reset_at END
         RETURNING hits, GREATEST(1, CEIL(EXTRACT(EPOCH FROM reset_at - clock_timestamp()))) AS retry_after`,
        values: [scope, hash, windowMs, max],
        query_timeout: 4000,
      });
      row = result.rows[0];
      if (!row || !Number.isSafeInteger(Number(row.hits)) || Number(row.hits) < 1) throw new Error('Invalid limiter result');
    } catch {
      return res.status(503).json({ ok: false, error: 'Rate limit service unavailable' });
    }
    if (Number(row.hits) > max) {
      res.setHeader('Retry-After', String(Math.max(1, Number(row.retry_after) || 1)));
      return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
    }
    return next();
  };
}
// Invoke from an authorized maintenance worker, not from incoming requests.
async function pruneExpiredRateLimitBuckets(pool, batchSize = 1000) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10000) throw new TypeError('Invalid cleanup batch size');
  const result = await pool.query(
    `WITH expired AS (
       SELECT scope, principal_hash FROM aca_rate_limit_buckets
       WHERE reset_at <= clock_timestamp()
       ORDER BY reset_at LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     DELETE FROM aca_rate_limit_buckets AS b USING expired AS e
     WHERE b.scope = e.scope AND b.principal_hash = e.principal_hash
       AND b.reset_at <= clock_timestamp()`, [batchSize]);
  return result.rowCount;
}
// Bounded maintenance invocation; scheduling and database grants are external.
async function runRateLimitMaintenance(pool, { batchSize = 1000, maxBatches = 5 } = {}) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10000 ||
      !Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > 20) {
    throw new TypeError('Invalid maintenance budget');
  }
  let deleted = 0;
  for (let i = 0; i < maxBatches; i++) {
    const count = await pruneExpiredRateLimitBuckets(pool, batchSize);
    if (!Number.isSafeInteger(count) || count < 0 || count > batchSize) throw new Error('Invalid cleanup result');
    deleted += count;
    if (count < batchSize) return { deleted, batches: i + 1, budgetExhausted: false };
  }
  return { deleted, batches: maxBatches, budgetExhausted: true };
}
module.exports = { createPostgresRateLimiter, pruneExpiredRateLimitBuckets, runRateLimitMaintenance };
