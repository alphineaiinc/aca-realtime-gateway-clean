"use strict";
// Read signed-inbox observations only. Never grants entitlements, changes
// subscription state at the provider, or interprets arrival order as event order.
const statuses=new Set(["incomplete","incomplete_expired","trialing","active","past_due","canceled","unpaid","paused"]);
function createSubscriptionOverview(query){
 return async function subscriptionOverview(req,res){
  res.set("Cache-Control","private, no-store");
  const tenant=req.tenant_id;
  if(!Number.isSafeInteger(tenant)||tenant<1)return res.status(401).json({ok:false,error:"unauthorized"});
  if(Object.keys(req.query||{}).length)return res.status(400).json({ok:false,error:"unsupported_query"});
  try{
   const {rows}=await query(`WITH observations AS (
     SELECT e.payload->'data'->'object'->>'id' AS subscription_id,
       e.payload->'data'->'object'->>'status' AS status,
       c.stripe_customer_id AS customer_id, c.tenant_id AS owner_tenant,
       e.payload->>'type' AS event_type,
       CASE WHEN jsonb_typeof(e.payload->'created')='number'
         AND e.payload->>'created' ~ '^[0-9]{1,12}$' THEN (e.payload->>'created')::bigint END AS event_time
     FROM public.aca_stripe_event_inbox e
     JOIN public.aca_stripe_customer_identity c ON c.stripe_customer_id=e.payload->'data'->'object'->>'customer'
     WHERE e.event_id=e.payload->>'id' AND c.livemode=true AND e.payload->'livemode'='true'::jsonb
       AND NOT (e.payload ? 'account')
       AND e.payload->>'type' IN ('customer.subscription.created','customer.subscription.updated','customer.subscription.deleted')
       AND e.payload->'data'->'object'->>'object'='subscription'
       AND e.payload->'data'->'object'->>'id' ~ '^sub_[A-Za-z0-9]+$'
   ), relevant AS (
     SELECT DISTINCT subscription_id FROM observations WHERE owner_tenant=$1
   ), ranked AS (
     SELECT o.*,dense_rank() OVER(PARTITION BY o.subscription_id ORDER BY event_time DESC NULLS FIRST) AS rank
     FROM observations o JOIN relevant r USING(subscription_id)
   ), conflicts AS (
     SELECT subscription_id, count(DISTINCT customer_id)>1 AS conflicting_owner,
       min(event_time) FILTER (WHERE status IN ('canceled','incomplete_expired')
         OR event_type='customer.subscription.deleted') AS terminal_time,
       bool_or(event_type='customer.subscription.deleted' AND status IS DISTINCT FROM 'canceled') AS invalid_deletion
     FROM ranked GROUP BY subscription_id
   ) SELECT subscription_id, count(*)::int AS observations,
       min(status) AS status,min(event_type) AS event_type,min(event_time)::text AS event_time,
       bool_or(conflicting_owner OR invalid_deletion OR coalesce(event_time>terminal_time,false)) AS conflicting_history
     FROM ranked JOIN conflicts USING(subscription_id)
     WHERE rank=1 GROUP BY subscription_id ORDER BY subscription_id LIMIT 101`,[tenant]);
   if(rows.length>100)return res.status(503).json({ok:false,error:"subscription_overview_unavailable"});
   const subscriptions=rows.map(r=>{
    const valid=!r.conflicting_history&&r.observations===1&&r.event_time!==null&&statuses.has(r.status)&&
      (r.event_type!=="customer.subscription.deleted"||r.status==="canceled");
    return {observedStatus:valid?r.status:"unknown",observedAt:valid?r.event_time:null};
   });
   return res.json({ok:true,coverage:"provider_event_observations_only",subscriptions,
     authoritativeCurrentState:false,entitlementsGranted:false});
  }catch{return res.status(503).json({ok:false,error:"subscription_overview_unavailable"});}
 };
}
module.exports={createSubscriptionOverview};
