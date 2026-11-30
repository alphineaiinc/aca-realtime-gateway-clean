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
   // Serialize fixture dependency mutations with cleanup; bounded lock timeout fails closed.
   await c.query("LOCK TABLE public.aca_customer_requests,public.aca_request_outbox,public.aca_whatsapp_reminder_fixture,public.aca_whatsapp_inbound,public.aca_whatsapp_escalations,public.aca_retention_fixture_message_hold,public.aca_retention_fixture_request_closure,public.aca_retention_fixture_conversation_closure IN SHARE ROW EXCLUSIVE MODE");
   const args=[tenantId,policy.age_seconds];
   // Only abandoned pending messages without downstream reply/escalation. Retain identity and sender binding.
   const inbound=await c.query(`WITH picked AS (
    SELECT i.account_id,i.message_id FROM public.aca_whatsapp_inbound i
    WHERE i.tenant_id=$1 AND i.state='pending' AND i.recorded_at<now()-make_interval(secs=>$2::integer)
    AND EXISTS(SELECT 1 FROM public.aca_retention_fixture_message_hold h WHERE h.tenant_id=i.tenant_id AND h.account_id=i.account_id AND h.message_id=i.message_id AND h.hold_status='clear' FOR UPDATE)
    AND EXISTS(SELECT 1 FROM public.aca_whatsapp_conversations v JOIN public.aca_retention_fixture_conversation_closure h USING(account_id,number_id,tenant_id,sender) WHERE v.tenant_id=i.tenant_id AND v.account_id=i.account_id AND v.number_id=i.number_id AND v.sender=i.sender AND h.hold_status='clear' AND h.observed_updated_at=v.updated_at AND h.closed_at>=i.recorded_at AND h.closed_at<now()-make_interval(secs=>$2::integer) FOR UPDATE OF v,h)
    AND NOT EXISTS(SELECT 1 FROM public.aca_whatsapp_replies r WHERE r.account_id=i.account_id AND r.message_id=i.message_id AND r.tenant_id=i.tenant_id)
    AND NOT EXISTS(SELECT 1 FROM public.aca_whatsapp_escalations e WHERE e.account_id=i.account_id AND e.message_id=i.message_id AND e.tenant_id=i.tenant_id)
    ORDER BY i.recorded_at,i.account_id,i.message_id LIMIT 100 FOR UPDATE OF i SKIP LOCKED
   ), cleared AS (UPDATE public.aca_whatsapp_inbound i SET pending_text=NULL,state='denied' FROM picked p WHERE i.tenant_id=$1 AND i.account_id=p.account_id AND i.message_id=p.message_id RETURNING i.tenant_id,i.account_id,i.message_id,i.recorded_at) INSERT INTO public.aca_retention_fixture_content_ledger(tenant_id,record_kind,identity,revision) SELECT tenant_id,'inbound',jsonb_build_array(account_id,message_id),recorded_at FROM cleared`,args);
   // Clear only expired confirmation credentials; preserve slots and active workflows until separately approved.
   const conv=await c.query(`WITH picked AS (
    SELECT account_id,number_id,tenant_id,sender FROM public.aca_whatsapp_conversations
    WHERE tenant_id=$1 AND confirmation_expires_at<=now() AND EXISTS(SELECT 1 FROM public.aca_retention_fixture_conversation_closure h WHERE h.tenant_id=aca_whatsapp_conversations.tenant_id AND h.account_id=aca_whatsapp_conversations.account_id AND h.number_id=aca_whatsapp_conversations.number_id AND h.sender=aca_whatsapp_conversations.sender AND h.hold_status='clear' AND h.observed_updated_at=aca_whatsapp_conversations.updated_at FOR UPDATE) ORDER BY confirmation_expires_at,account_id,number_id,sender LIMIT 100 FOR UPDATE SKIP LOCKED
   ), cleared AS (UPDATE public.aca_whatsapp_conversations c SET confirmation_code=NULL,confirmation_expires_at=NULL FROM picked p
    WHERE c.tenant_id=$1 AND c.account_id=p.account_id AND c.number_id=p.number_id AND c.sender=p.sender RETURNING c.tenant_id,c.account_id,c.number_id,c.sender,c.updated_at) INSERT INTO public.aca_retention_fixture_content_ledger(tenant_id,record_kind,identity,revision) SELECT tenant_id,'confirmation',jsonb_build_array(account_id,number_id,sender),updated_at FROM cleared`,[tenantId]);
   // Terminal observations only; unknown timestamps and unresolved escalations deny cleanup.
   const replies=await c.query(`WITH picked AS (
    SELECT r.account_id,r.message_id,r.tenant_id FROM public.aca_whatsapp_replies r
    JOIN public.aca_whatsapp_delivery_fixture d USING(account_id,message_id,tenant_id)
    WHERE r.tenant_id=$1 AND r.body IS NOT NULL AND d.state IN ('acknowledged','not_delivered')
    AND EXISTS(SELECT 1 FROM public.aca_retention_fixture_message_hold h WHERE h.tenant_id=r.tenant_id AND h.account_id=r.account_id AND h.message_id=r.message_id AND h.hold_status='clear' FOR UPDATE)
    AND d.terminal_observed_at<now()-make_interval(secs=>$2::integer)
    AND NOT EXISTS(SELECT 1 FROM public.aca_whatsapp_escalations e WHERE e.account_id=r.account_id AND e.message_id=r.message_id AND e.tenant_id=r.tenant_id AND e.resolved_at IS NULL)
    ORDER BY d.terminal_observed_at,r.account_id,r.message_id LIMIT 100 FOR UPDATE OF r,d SKIP LOCKED
   ), cleared AS (
    UPDATE public.aca_whatsapp_replies r SET body=NULL,content_cleared_at=now() FROM picked p
    WHERE r.tenant_id=$1 AND r.account_id=p.account_id AND r.message_id=p.message_id RETURNING r.tenant_id,r.account_id,r.message_id
   ) INSERT INTO public.aca_retention_fixture_tombstones(tenant_id,account_id,message_id) SELECT tenant_id,account_id,message_id FROM cleared`,args);
   // Explicit closure only; preserve request identity and all FK edges.
   const requests=await c.query(`WITH picked AS (
    SELECT q.id FROM public.aca_customer_requests q JOIN public.aca_retention_fixture_request_closure h ON h.request_id=q.id AND h.tenant_id=q.tenant_id
    WHERE q.tenant_id=$1 AND q.channel='whatsapp' AND q.details<>'{}'::jsonb AND h.hold_status='clear' AND h.closed_at<now()-make_interval(secs=>$2::integer)
    AND EXISTS(SELECT 1 FROM public.aca_request_outbox o WHERE o.request_id=q.id AND o.tenant_id=q.tenant_id AND o.delivered_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM public.aca_whatsapp_reminder_fixture m WHERE m.request_id=q.id AND m.tenant_id=q.tenant_id AND m.state<>'denied')
    ORDER BY q.id LIMIT 100 FOR UPDATE OF q,h SKIP LOCKED
   ), cleared AS (UPDATE public.aca_customer_requests q SET details='{}'::jsonb FROM picked p WHERE q.tenant_id=$1 AND q.id=p.id RETURNING q.tenant_id,q.id,q.created_at) INSERT INTO public.aca_retention_fixture_content_ledger(tenant_id,record_kind,identity,revision) SELECT tenant_id,'request',jsonb_build_array(id::text),created_at FROM cleared`,args);
   const slots=await c.query(`WITH picked AS (
    SELECT v.account_id,v.number_id,v.tenant_id,v.sender FROM public.aca_whatsapp_conversations v JOIN public.aca_retention_fixture_conversation_closure h USING(account_id,number_id,tenant_id,sender)
    WHERE v.tenant_id=$1 AND h.hold_status='clear' AND h.observed_updated_at=v.updated_at AND h.closed_at<now()-make_interval(secs=>$2::integer)
    AND v.confirmation_code IS NULL AND (v.slots<>'{}'::jsonb OR v.intent IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM public.aca_customer_requests q WHERE q.tenant_id=v.tenant_id AND q.channel='whatsapp' AND q.details<>'{}'::jsonb)
    AND NOT EXISTS(SELECT 1 FROM public.aca_whatsapp_inbound i WHERE i.tenant_id=v.tenant_id AND i.account_id=v.account_id AND i.number_id=v.number_id AND i.sender=v.sender AND i.state='pending')
    AND NOT EXISTS(SELECT 1 FROM public.aca_whatsapp_inbound i JOIN public.aca_whatsapp_escalations e USING(account_id,message_id,tenant_id) WHERE i.tenant_id=v.tenant_id AND i.account_id=v.account_id AND i.number_id=v.number_id AND i.sender=v.sender AND e.resolved_at IS NULL)
    ORDER BY v.account_id,v.number_id,v.sender LIMIT 100 FOR UPDATE OF v,h SKIP LOCKED
   ), cleared AS (UPDATE public.aca_whatsapp_conversations v SET slots='{}'::jsonb,intent=NULL FROM picked p WHERE v.tenant_id=$1 AND v.account_id=p.account_id AND v.number_id=p.number_id AND v.sender=p.sender RETURNING v.tenant_id,v.account_id,v.number_id,v.sender,v.updated_at) INSERT INTO public.aca_retention_fixture_content_ledger(tenant_id,record_kind,identity,revision) SELECT tenant_id,'slots',jsonb_build_array(account_id,number_id,sender),updated_at FROM cleared`,args);
   await c.query("INSERT INTO public.aca_retention_fixture_audit(tenant_id,expired_inbound,cleared_conversations,cleared_replies,cleared_requests,cleared_slots) VALUES($1,$2,$3,$4,$5,$6)",[tenantId,inbound.rowCount,conv.rowCount,replies.rowCount,requests.rowCount,slots.rowCount]);
   await c.query("COMMIT");return {status:"completed",expiredInbound:inbound.rowCount,clearedConversations:conv.rowCount,clearedReplies:replies.rowCount,clearedRequests:requests.rowCount,clearedSlots:slots.rowCount};
  }catch{if(c)try{await c.query("ROLLBACK")}catch{}return {status:"unavailable"};}finally{if(c)c.release();}
 };
}
module.exports={createRetentionFixture};
