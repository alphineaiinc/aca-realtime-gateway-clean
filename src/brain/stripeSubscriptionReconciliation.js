"use strict";

const statuses = new Set(["incomplete", "incomplete_expired", "trialing", "active", "past_due", "canceled", "unpaid", "paused"]);
const terminal = new Set(["incomplete_expired", "canceled"]);
const lifecycleTypes = ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"];

function deriveObservation(rows) {
  const byTime = new Map();
  for (const { payload } of rows) {
    const time = payload.created;
    const status = payload.data.object.status;
    if (!Number.isSafeInteger(time) || time < 1 || !statuses.has(status) ||
        (payload.type === "customer.subscription.deleted" && status !== "canceled")) return null;
    if (byTime.has(time) && byTime.get(time) !== status) return null;
    byTime.set(time, status);
  }
  let latest = null;
  for (const [time, status] of [...byTime].sort(([a], [b]) => a - b)) {
    if (latest && terminal.has(latest.status) && latest.status !== status) return null;
    latest = { time, status };
  }
  return latest;
}

function isScopedEvent(event, binding) {
  const obj = event.payload?.data?.object;
  return binding && event.payload.id === event.event_id &&
    !Object.hasOwn(event.payload, "account") && !Object.hasOwn(event.payload, "context") &&
    event.payload.livemode === binding.livemode && obj?.object === "subscription" &&
    obj.customer === binding.stripe_customer_id && obj.currency === binding.currency;
}

// Explicit offline invocation. This projects signed evidence and cannot grant entitlements.
async function reconcileSubscriptionOne(pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [event] } = await client.query(
      `SELECT event_id,payload,provider_account FROM public.aca_stripe_event_inbox
       WHERE reconciled_at IS NULL AND payload->>'type'=ANY($1::text[])
       ORDER BY created_at,event_id LIMIT 1 FOR UPDATE SKIP LOCKED`, [lifecycleTypes]
    );
    if (!event) {
      await client.query("COMMIT");
      return false;
    }
    const id = event.payload?.data?.object?.id;
    const mode = event.payload?.livemode;
    let outcome = "unmatched";
    if (event.provider_account && typeof mode === "boolean" && typeof id === "string") {
      const scope = [event.provider_account, id, mode];
      const { rows: [binding] } = await client.query(
        `SELECT stripe_customer_id,currency,livemode FROM public.aca_stripe_subscription_lifecycle
         WHERE provider_account=$1 AND subscription_id=$2 AND livemode=$3 FOR UPDATE`, scope
      );
      if (isScopedEvent(event, binding)) {
        // Re-read the whole scoped stream after obtaining the subscription lock.
        // Worker arrival order cannot overwrite a later valid provider timestamp.
        const { rows } = await client.query(
          `SELECT event_id,payload FROM public.aca_stripe_event_inbox
           WHERE provider_account=$1 AND payload->'data'->'object'->>'id'=$2
             AND payload->'livemode'=to_jsonb($3::boolean) AND payload->>'type'=ANY($4::text[])
             AND payload->'data'->'object'->>'customer'=$5 AND payload->'data'->'object'->>'currency'=$6
           LIMIT 10001`, [...scope, lifecycleTypes, binding.stripe_customer_id, binding.currency]
        );
        const derived = rows.length <= 10000 && deriveObservation(rows.filter(row => isScopedEvent(row, binding)));
        await client.query(
          `UPDATE public.aca_stripe_subscription_lifecycle SET observed_status=$4,observed_at=$5
           WHERE provider_account=$1 AND subscription_id=$2 AND livemode=$3`,
          [...scope, derived?.status ?? "unknown", derived?.time ?? null]
        );
        outcome = !derived ? "quarantined" : event.payload.created < derived.time ? "stale" : "observed";
      }
    }
    await client.query(
      "UPDATE public.aca_stripe_event_inbox SET reconciled_at=NOW(),reconciliation_outcome=$2 WHERE event_id=$1",
      [event.event_id, outcome]
    );
    await client.query("COMMIT");
    return outcome;
  } catch {
    try { await client.query("ROLLBACK"); } catch {}
    throw Error("STRIPE_SUBSCRIPTION_RECONCILIATION_FAILED");
  } finally {
    client.release();
  }
}

module.exports = { reconcileSubscriptionOne };
