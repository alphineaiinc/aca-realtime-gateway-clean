"use strict";

// Scoped signed-inbox observations only. The commercial lifecycle remains inactive.
function createSubscriptionOverview(query) {
  return async function subscriptionOverview(req, res) {
    res.set("Cache-Control", "private, no-store");
    const tenant = req.tenant_id;
    if (!Number.isSafeInteger(tenant) || tenant < 1) return res.status(401).json({ ok: false, error: "unauthorized" });
    if (Object.keys(req.query || {}).length) return res.status(400).json({ ok: false, error: "unsupported_query" });
    try {
      const { rows } = await query(
        `SELECT observed_status,observed_at::text FROM public.aca_stripe_subscription_lifecycle
         WHERE tenant_id=$1 AND livemode=true ORDER BY provider_account,subscription_id LIMIT 101`, [tenant]
      );
      if (rows.length > 100) throw Error("SUBSCRIPTION_OVERVIEW_LIMIT");
      return res.json({
        ok: true, coverage: "provider_event_observations_only",
        subscriptions: rows.map(row => ({ observedStatus: row.observed_status, observedAt: row.observed_at })),
        authoritativeCurrentState: false, entitlementsGranted: false,
      });
    } catch {
      return res.status(503).json({ ok: false, error: "subscription_overview_unavailable" });
    }
  };
}

module.exports = { createSubscriptionOverview };
