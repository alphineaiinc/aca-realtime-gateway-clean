"use strict";
const {buildTextPayload}=require("./whatsappChannel");
// Builds a provider-format envelope only. No network client, transport or secret.
function createInactiveOutbound({pool,syntheticEnabled=false,expectedTenantId,expectedCheckpoint,expectedDigest}={}){
 return async function prepare({tenantId,account,messageId}={}){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(tenantId!==expectedTenantId||!Number.isSafeInteger(expectedTenantId)||expectedTenantId<1||!Number.isSafeInteger(expectedCheckpoint)||expectedCheckpoint<1||typeof expectedDigest!=="string"||!/^[a-f0-9]{64}$/.test(expectedDigest)||!Number.isSafeInteger(tenantId)||tenantId<1||typeof account!=="string"||typeof messageId!=="string")return {status:"denied"};
  try{
   const r=await pool.query(`SELECT i.number_id,i.sender,r.body FROM public.aca_whatsapp_replies r JOIN public.aca_whatsapp_inbound i USING(account_id,message_id,tenant_id)
   JOIN public.aca_whatsapp_bindings b USING(account_id,number_id,tenant_id)
   JOIN public.aca_whatsapp_consents s ON s.account_id=i.account_id AND s.number_id=i.number_id AND s.tenant_id=i.tenant_id AND s.sender=i.sender
   WHERE r.tenant_id=$1 AND r.account_id=$2 AND r.message_id=$3 AND r.state='disabled' AND r.body IS NOT NULL AND b.active AND s.active AND s.verified_at IS NOT NULL
   AND EXISTS(SELECT 1 FROM public.aca_retention_fixture_restore_receipt g JOIN public.aca_retention_fixture_policy p USING(tenant_id) WHERE g.tenant_id=r.tenant_id AND g.checkpoint=$4 AND g.digest=$5 AND p.enabled AND p.hold_status='clear')
   AND NOT EXISTS(SELECT 1 FROM public.aca_retention_fixture_tombstones t WHERE t.tenant_id=r.tenant_id AND t.account_id=r.account_id AND t.message_id=r.message_id)`,[tenantId,account,messageId,expectedCheckpoint,expectedDigest]);
   if(r.rowCount!==1)return {status:"denied"};
   const row=r.rows[0];return {status:"prepared_disabled",numberId:row.number_id,payload:buildTextPayload({recipient:row.sender,text:row.body})};
  }catch{return {status:"unavailable"};}
 };
}
module.exports={createInactiveOutbound};
