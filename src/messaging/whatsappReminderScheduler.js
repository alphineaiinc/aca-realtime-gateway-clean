"use strict";
// Internal synthetic scheduling only: recipient derived from persisted owner,
// never caller supplied. No timers, provider calls or transport.
function createReminderScheduler({pool,syntheticEnabled=false}={}){
 return async function schedule({tenantId,requestId,dueAt}={}){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(tenantId)||tenantId<1||typeof requestId!=="string"||!/^[1-9][0-9]{0,18}$/.test(requestId)||typeof dueAt!=="string")return {status:"denied"};
  const ms=Date.parse(dueAt);
  if(!Number.isFinite(ms)||ms<=Date.now()||ms>Date.now()+30*86400000)return {status:"denied"};
  try{
   const r=await pool.query(`INSERT INTO public.aca_whatsapp_reminder_fixture(account_id,number_id,tenant_id,sender,request_id,due_at)
   SELECT o.account_id,o.number_id,o.tenant_id,o.sender,o.request_id,$3::timestamptz FROM public.aca_whatsapp_request_owners o
   JOIN public.aca_whatsapp_consents s USING(account_id,number_id,tenant_id,sender)
   JOIN public.aca_whatsapp_bindings b USING(account_id,number_id,tenant_id)
   WHERE o.tenant_id=$1 AND o.request_id=$2 AND s.active AND b.active AND s.verified_at IS NOT NULL
   AND $3::timestamptz>now() AND $3::timestamptz<=now()+interval '30 days'
   ON CONFLICT(tenant_id,request_id,due_at) DO NOTHING RETURNING reminder_id`,[tenantId,requestId,new Date(ms).toISOString()]);
   return {status:r.rowCount===1?"scheduled_disabled":"denied"};
  }catch{return {status:"unavailable"};}
 };
}
module.exports={createReminderScheduler};
