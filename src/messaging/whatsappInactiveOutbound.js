"use strict";
const {buildTextPayload}=require("./whatsappChannel");
// Builds a provider-format envelope only. No network client, transport or secret.
function createInactiveOutbound({pool,syntheticEnabled=false}={}){
 return async function prepare({tenantId,account,messageId}={}){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(tenantId)||tenantId<1||typeof account!=="string"||typeof messageId!=="string")return {status:"denied"};
  try{
   const r=await pool.query(`SELECT i.number_id,i.sender,r.body FROM public.aca_whatsapp_replies r JOIN public.aca_whatsapp_inbound i USING(account_id,message_id,tenant_id)
   JOIN public.aca_whatsapp_bindings b USING(account_id,number_id,tenant_id)
   JOIN public.aca_whatsapp_consents s ON s.account_id=i.account_id AND s.number_id=i.number_id AND s.tenant_id=i.tenant_id AND s.sender=i.sender
   WHERE r.tenant_id=$1 AND r.account_id=$2 AND r.message_id=$3 AND r.state='disabled' AND r.body IS NOT NULL AND b.active AND s.active AND s.verified_at IS NOT NULL`,[tenantId,account,messageId]);
   if(r.rowCount!==1)return {status:"denied"};
   const row=r.rows[0];return {status:"prepared_disabled",numberId:row.number_id,payload:buildTextPayload({recipient:row.sender,text:row.body})};
  }catch{return {status:"unavailable"};}
 };
}
module.exports={createInactiveOutbound};
