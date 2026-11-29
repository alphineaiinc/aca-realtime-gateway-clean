"use strict";
// No production composition, live SDK or network transport. Explicit synthetic
// fixture injection only; reserve before execution, never automatically retry.
function createSubscriptionLifecycle({pool,execute,reconcile,policies=[],syntheticEnabled=false}={}){
 const rules=new Map();
 for(const p of policies){
  if(!Number.isSafeInteger(p.tenantId)||p.tenantId<1||!/^price_[A-Za-z0-9]+$/.test(p.priceId)||rules.has(p.tenantId))throw Error("INVALID_POLICY");
  rules.set(p.tenantId,p.priceId);
 }
 async function transaction(tenantId,fn){
  const client=await pool.connect();
  try{await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");await client.query("SELECT pg_advisory_xact_lock(804196,$1::integer)",[tenantId]);const result=await fn(client);await client.query("COMMIT");return result;}
  catch(err){try{await client.query("ROLLBACK");}catch{}throw err;}finally{client.release();}
 }
 const query=(...args)=>pool.query(...args);
 function matches(input,result){
  return result&&result.livemode===false&&result.tenantId===input.tenantId&&result.customerId===input.customerId&&result.operationId===input.operationId&&result.action===input.action&&result.priceId===input.priceId&&/^sub_[A-Za-z0-9]+$/.test(result.subscriptionId)&&(input.action==="create"||result.subscriptionId===input.subscriptionId)&&result.status===(input.action==="cancel"?"canceled":"active");
 }
 function inputFor(row){return Object.freeze({tenantId:row.tenant_id,operationId:row.operation_id,action:row.action,customerId:row.customer_id,subscriptionId:row.subscription_id,priceId:row.price_id,livemode:false});}
 async function run({tenantId,operationId,action}={}){
  if(syntheticEnabled!==true)return {status:"disabled"};
  const price=rules.get(tenantId);
  if(!price||typeof operationId!=="string"||!/^[A-Za-z0-9_-]{16,80}$/.test(operationId)||!["create","renew","cancel"].includes(action)||typeof execute!=="function")return {status:"denied"};
  let row;
  try{
   const result=await transaction(tenantId,client=>client.query(`WITH identity AS (
    SELECT stripe_customer_id FROM public.aca_stripe_customer_identity WHERE tenant_id=$1 AND livemode=false
   ), previous AS (
    SELECT action,result_subscription_id,price_id,customer_id FROM public.aca_subscription_operations
    WHERE tenant_id=$1 AND state='confirmed' ORDER BY sequence_id DESC LIMIT 1
   ) INSERT INTO public.aca_subscription_operations(tenant_id,customer_id,operation_id,action,subscription_id,price_id)
   SELECT $1,identity.stripe_customer_id,$2,$3,CASE WHEN $3='create' THEN NULL ELSE previous.result_subscription_id END,$4
   FROM identity LEFT JOIN previous ON true
   WHERE NOT EXISTS (SELECT 1 FROM public.aca_subscription_operations WHERE tenant_id=$1 AND state IN ('reserved','uncertain')) AND (($3='create' AND (previous.action IS NULL OR previous.action='cancel'))
      OR ($3 IN ('renew','cancel') AND previous.action IN ('create','renew') AND previous.price_id=$4 AND previous.customer_id=identity.stripe_customer_id))
   ON CONFLICT DO NOTHING RETURNING *`,[tenantId,operationId,action,price]));
   row=result.rows[0];
   if(!row)return {status:"not_reserved"};
  }catch{return {status:"reservation_unavailable"};}
  try{
   const input=inputFor(row);
   // A dedicated session lock spans the synthetic side effect and acknowledgement.
   // Recovery must acquire this same lock; age alone never establishes abandonment.
   const worker=await pool.connect();
   try{
    await worker.query("SELECT pg_advisory_lock(804197,$1::integer)",[tenantId]);
    const current=await worker.query("SELECT state FROM public.aca_subscription_operations WHERE tenant_id=$1 AND operation_id=$2",[tenantId,operationId]);
    if(current.rows[0]?.state!=="reserved")return {status:"uncertain"};
    const result=await execute(input);
   if(!matches(input,result))throw Error("AMBIGUOUS_RESULT");
   const saved=await transaction(tenantId,client=>client.query("UPDATE public.aca_subscription_operations SET state='confirmed',result_subscription_id=$3 WHERE tenant_id=$1 AND operation_id=$2 AND state='reserved' RETURNING operation_id",[tenantId,operationId,result.subscriptionId]));
   if(saved.rows.length!==1)throw Error("ACK_FAILED");
   return {status:"confirmed"};
   }finally{worker.release(true);}
  }catch{
   try{await query("UPDATE public.aca_subscription_operations SET state='uncertain' WHERE tenant_id=$1 AND operation_id=$2 AND state='reserved'",[tenantId,operationId]);}catch{}
   return {status:"uncertain"};
  }
 }
 // Explicit crash recovery only. Never execute again. A live worker holding
 // the session lock prevents recovery; a crashed connection releases it.
 run.recover=async({tenantId,operationId}={})=>{
  if(syntheticEnabled!==true||!rules.has(tenantId)||typeof operationId!=="string")return {status:"disabled"};
  let worker;
  try{
   worker=await pool.connect();
   const lock=await worker.query("SELECT pg_try_advisory_lock(804197,$1::integer) AS acquired",[tenantId]);
   if(lock.rows[0]?.acquired!==true)return {status:"worker_active"};
   const saved=await transaction(tenantId,client=>client.query("UPDATE public.aca_subscription_operations SET state='uncertain' WHERE tenant_id=$1 AND operation_id=$2 AND state='reserved' RETURNING operation_id",[tenantId,operationId]));
   return {status:saved.rows.length===1?"uncertain":"not_recovered"};
  }catch{return {status:"recovery_unavailable"};}
  finally{if(worker)worker.release(true);}
 };
 // Read-only trusted synthetic reconciliation, never re-executes a mutation.
 run.reconcile=async({tenantId,operationId}={})=>{
  if(syntheticEnabled!==true||!rules.has(tenantId)||typeof reconcile!=="function")return {status:"disabled"};
  try{
   const {rows}=await query("SELECT * FROM public.aca_subscription_operations WHERE tenant_id=$1 AND operation_id=$2 AND state='uncertain'",[tenantId,operationId]);
   if(rows.length!==1||rows[0].price_id!==rules.get(tenantId))return {status:"not_reconciled"};
   const input=inputFor(rows[0]),result=await reconcile(input);
   if(!matches(input,result))return {status:"uncertain"};
   const saved=await transaction(tenantId,client=>client.query("UPDATE public.aca_subscription_operations SET state='confirmed',result_subscription_id=$3 WHERE tenant_id=$1 AND operation_id=$2 AND state='uncertain' RETURNING operation_id",[tenantId,operationId,result.subscriptionId]));
   return {status:saved.rows.length===1?"confirmed":"not_reconciled"};
  }catch{return {status:"uncertain"};}
 };
 // A synthetic entitlement can only deny or admit inside the test fixture.
 // It shares the existing entitlement decision's interface but never grants
 // a live entitlement or reads a live customer binding.
 run.authorizeSynthetic=async tenantId=>{
  const deny=reason=>Object.freeze({allowed:false,reason});
  if(syntheticEnabled!==true||!rules.has(tenantId))return deny("disabled_or_unconfigured");
  try{
   return await transaction(tenantId,async client=>{
    const {rows}=await client.query("SELECT o.action,o.state,o.price_id FROM public.aca_subscription_operations o JOIN public.aca_stripe_customer_identity c ON c.tenant_id=o.tenant_id AND c.stripe_customer_id=o.customer_id AND c.livemode=false WHERE o.tenant_id=$1 ORDER BY o.sequence_id DESC LIMIT 1",[tenantId]);
    const row=rows[0];
    if(!row||row.state!=="confirmed"||!["create","renew"].includes(row.action)||row.price_id!==rules.get(tenantId))return deny("synthetic_lifecycle_ineligible");
    return Object.freeze({allowed:true,reason:"synthetic_lifecycle_only",livemode:false});
   });
  }catch{return deny("verification_unavailable");}
 };
 return Object.freeze(run);
}
module.exports={createSubscriptionLifecycle,inactiveLifecycle:createSubscriptionLifecycle()};
