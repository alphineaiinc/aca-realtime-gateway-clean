"use strict";
// Fixture-only boundary; no production entrypoint, scheduler or policy adoption.
// Inbound rows are tombstoned rather than deleted to retain replay identity.
function createRetentionFixture({pool,syntheticEnabled=false}={}){
 return async function cleanup(tenantId){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(tenantId)||tenantId<1)return {status:"denied"};
  let c;
  try{
   c=await pool.connect();await c.query("BEGIN");
   await c.query("SET LOCAL statement_timeout='3000ms'; SET LOCAL lock_timeout='1000ms'; SET LOCAL idle_in_transaction_session_timeout='5000ms'");
   const policy=(await c.query("SELECT enabled,hold_status,age_seconds FROM public.aca_retention_fixture_policy WHERE tenant_id=$1 FOR UPDATE",[tenantId])).rows[0];
   if(!policy||policy.enabled!==true||policy.hold_status!=="clear"){await c.query("ROLLBACK");return {status:"denied"};}
   const args=[tenantId,policy.age_seconds];
   // Only abandoned pending messages without downstream reply/escalation. Retain identity and sender binding.
   const inbound=await c.query(`WITH picked AS (
    SELECT i.account_id,i.message_id FROM public.aca_whatsapp_inbound i
    WHERE i.tenant_id=$1 AND i.state='pending' AND i.recorded_at<now()-make_interval(secs=>$2::integer)
    AND NOT EXISTS(SELECT 1 FROM public.aca_whatsapp_replies r WHERE r.account_id=i.account_id AND r.message_id=i.message_id AND r.tenant_id=i.tenant_id)
    AND NOT EXISTS(SELECT 1 FROM public.aca_whatsapp_escalations e WHERE e.account_id=i.account_id AND e.message_id=i.message_id AND e.tenant_id=i.tenant_id)
    ORDER BY i.recorded_at,i.account_id,i.message_id LIMIT 100 FOR UPDATE OF i SKIP LOCKED
   ) UPDATE public.aca_whatsapp_inbound i SET pending_text=NULL,state='denied' FROM picked p WHERE i.tenant_id=$1 AND i.account_id=p.account_id AND i.message_id=p.message_id`,args);
   // Clear only expired confirmation credentials; preserve slots and active workflows until separately approved.
   const conv=await c.query(`WITH picked AS (
    SELECT account_id,number_id,tenant_id,sender FROM public.aca_whatsapp_conversations
    WHERE tenant_id=$1 AND confirmation_expires_at<=now() ORDER BY confirmation_expires_at,account_id,number_id,sender LIMIT 100 FOR UPDATE SKIP LOCKED
   ) UPDATE public.aca_whatsapp_conversations c SET confirmation_code=NULL,confirmation_expires_at=NULL FROM picked p
    WHERE c.tenant_id=$1 AND c.account_id=p.account_id AND c.number_id=p.number_id AND c.sender=p.sender`,[tenantId]);
   await c.query("INSERT INTO public.aca_retention_fixture_audit(tenant_id,expired_inbound,cleared_conversations) VALUES($1,$2,$3)",[tenantId,inbound.rowCount,conv.rowCount]);
   await c.query("COMMIT");return {status:"completed",expiredInbound:inbound.rowCount,clearedConversations:conv.rowCount};
  }catch{if(c)try{await c.query("ROLLBACK")}catch{}return {status:"unavailable"};}finally{if(c)c.release();}
 };
}
module.exports={createRetentionFixture};
