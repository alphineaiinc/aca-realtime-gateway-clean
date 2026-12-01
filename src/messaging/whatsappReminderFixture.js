"use strict";
// Synthetic due-state processing only. No send, timer, scheduler or provider.
function createReminderFixture({pool,syntheticEnabled=false}={}){
 return async function processDue(tenantId){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(tenantId)||tenantId<1)return {status:"denied"};
  let c;
  try{
   c=await pool.connect();await c.query("BEGIN");
   await c.query("SET LOCAL statement_timeout='3000ms'; SET LOCAL lock_timeout='1000ms'");
   const r=(await c.query("SELECT * FROM public.aca_whatsapp_reminder_fixture WHERE tenant_id=$1 AND state='pending' AND due_at<=now() ORDER BY due_at,reminder_id LIMIT 1 FOR UPDATE SKIP LOCKED",[tenantId])).rows[0];
   if(!r){await c.query("COMMIT");return {status:"empty"};}
   const a=await c.query(`SELECT s.tenant_id FROM public.aca_whatsapp_consents s JOIN public.aca_whatsapp_bindings b USING(account_id,number_id,tenant_id)
    JOIN public.aca_whatsapp_request_owners q USING(account_id,number_id,tenant_id,sender)
    WHERE s.account_id=$1 AND s.number_id=$2 AND s.tenant_id=$3 AND s.sender=$4 AND s.active AND b.active AND s.verified_at IS NOT NULL AND q.request_id=$5 FOR SHARE OF s,b,q`,[r.account_id,r.number_id,tenantId,r.sender,r.request_id]);
   const status=a.rowCount===1?"ready_disabled":"denied";
   await c.query("UPDATE public.aca_whatsapp_reminder_fixture SET state=$2 WHERE reminder_id=$1",[r.reminder_id,status]);await c.query("COMMIT");return {status};
  }catch{if(c)try{await c.query("ROLLBACK")}catch{}return {status:"unavailable"};}finally{if(c)c.release();}
 };
}
module.exports={createReminderFixture};
