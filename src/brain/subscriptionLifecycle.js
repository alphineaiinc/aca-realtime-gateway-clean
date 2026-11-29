"use strict";
// No production composition, live SDK or network transport. Explicit synthetic
// fixture injection only; reserve before execution, never automatically retry.
function createSubscriptionLifecycle({query,execute,policies=[],syntheticEnabled=false}={}){
 const rules=new Map();
 for(const p of policies){
  if(!Number.isSafeInteger(p.tenantId)||p.tenantId<1||!/^price_[A-Za-z0-9]+$/.test(p.priceId)||rules.has(p.tenantId))throw Error("INVALID_POLICY");
  rules.set(p.tenantId,p.priceId);
 }
 return async function run({tenantId,operationId,action}={}){
  if(syntheticEnabled!==true)return {status:"disabled"};
  const price=rules.get(tenantId);
  if(!price||typeof operationId!=="string"||!/^[A-Za-z0-9_-]{16,80}$/.test(operationId)||!["create","renew","cancel"].includes(action)||typeof execute!=="function")return {status:"denied"};
  let row;
  try{
   const result=await query(`WITH identity AS (
    SELECT stripe_customer_id FROM public.aca_stripe_customer_identity WHERE tenant_id=$1 AND livemode=false
   ), previous AS (
    SELECT action,result_subscription_id,price_id FROM public.aca_subscription_operations
    WHERE tenant_id=$1 AND state='confirmed' ORDER BY created_at DESC,operation_id DESC LIMIT 1
   ) INSERT INTO public.aca_subscription_operations(tenant_id,customer_id,operation_id,action,subscription_id,price_id)
   SELECT $1,identity.stripe_customer_id,$2,$3,CASE WHEN $3='create' THEN NULL ELSE previous.result_subscription_id END,$4
   FROM identity LEFT JOIN previous ON true
   WHERE ($3='create' AND (previous.action IS NULL OR previous.action='cancel'))
      OR ($3 IN ('renew','cancel') AND previous.action IN ('create','renew') AND previous.price_id=$4)
   ON CONFLICT DO NOTHING RETURNING *`,[tenantId,operationId,action,price]);
   row=result.rows[0];
   if(!row)return {status:"not_reserved"};
  }catch{return {status:"reservation_unavailable"};}
  try{
   const input=Object.freeze({tenantId,operationId,action,customerId:row.customer_id,subscriptionId:row.subscription_id,priceId:price,livemode:false});
   const result=await execute(input);
   if(!result||result.livemode!==false||result.customerId!==input.customerId||result.operationId!==operationId||result.action!==action||result.priceId!==price||!/^sub_[A-Za-z0-9]+$/.test(result.subscriptionId)||(action!=="create"&&result.subscriptionId!==input.subscriptionId)||result.status!==(action==="cancel"?"canceled":"active"))throw Error("AMBIGUOUS_RESULT");
   const saved=await query("UPDATE public.aca_subscription_operations SET state='confirmed',result_subscription_id=$3 WHERE tenant_id=$1 AND operation_id=$2 AND state='reserved' RETURNING operation_id",[tenantId,operationId,result.subscriptionId]);
   if(saved.rows.length!==1)throw Error("ACK_FAILED");
   return {status:"confirmed"};
  }catch{
   try{await query("UPDATE public.aca_subscription_operations SET state='uncertain' WHERE tenant_id=$1 AND operation_id=$2 AND state='reserved'",[tenantId,operationId]);}catch{}
   return {status:"uncertain"};
  }
 };
}
module.exports={createSubscriptionLifecycle,inactiveLifecycle:createSubscriptionLifecycle()};
