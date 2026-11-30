"use strict";
// No public endpoint. Only trusted synthetic fixture callers may attest lifecycle events.
// Exact observed revision protects a reopened conversation from stale closure.
function createClosureFixture({pool,syntheticEnabled=false}={}){
 async function closeRequest({tenantId,requestId}={}){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(tenantId)||tenantId<1||typeof requestId!=="string"||!/^[1-9][0-9]{0,18}$/.test(requestId))return {status:"denied"};
  try{const r=await pool.query("INSERT INTO public.aca_retention_fixture_request_closure(request_id,tenant_id) SELECT id,tenant_id FROM public.aca_customer_requests WHERE tenant_id=$1 AND id=$2 ON CONFLICT DO NOTHING",[tenantId,requestId]);return {status:r.rowCount===1?"recorded":"denied"};}catch{return {status:"unavailable"};}
 }
 async function abandonConversation({tenantId,account,number,sender,revision}={}){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(tenantId)||tenantId<1||![account,number,sender].every(v=>typeof v==="string"&&/^[0-9]{1,32}$/.test(v))||typeof revision!=="string"||!Number.isFinite(Date.parse(revision)))return {status:"denied"};
  try{const r=await pool.query(`INSERT INTO public.aca_retention_fixture_conversation_closure(account_id,number_id,tenant_id,sender,observed_updated_at)
   SELECT account_id,number_id,tenant_id,sender,updated_at FROM public.aca_whatsapp_conversations WHERE tenant_id=$1 AND account_id=$2 AND number_id=$3 AND sender=$4 AND updated_at=$5::timestamptz
   ON CONFLICT(account_id,number_id,tenant_id,sender) DO UPDATE SET observed_updated_at=EXCLUDED.observed_updated_at,closed_at=now(),hold_status=CASE WHEN aca_retention_fixture_conversation_closure.hold_status='held' THEN 'held' ELSE 'unknown' END WHERE aca_retention_fixture_conversation_closure.observed_updated_at<EXCLUDED.observed_updated_at`,[tenantId,account,number,sender,revision]);return {status:r.rowCount===1?"recorded":"denied"};}catch{return {status:"unavailable"};}
 }
 return Object.freeze({closeRequest,abandonConversation});
}
module.exports={createClosureFixture};
