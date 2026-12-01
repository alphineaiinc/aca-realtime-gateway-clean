"use strict";
const {createHmac,timingSafeEqual}=require("node:crypto");
// Internal composition only. No HTTP route or provider transport installed.
function createWhatsAppIngress({enabled=false,secret,lookupBinding,recordInbound}={}){
 return async function accept(raw,signature){
  if(enabled!==true)return {status:"disabled"};
  if(typeof secret!=="string"||secret.length<32||typeof lookupBinding!=="function"||typeof recordInbound!=="function")return {status:"unavailable"};
  if(!Buffer.isBuffer(raw)||raw.length>65536||typeof signature!=="string"||!/^sha256=[a-f0-9]{64}$/.test(signature))return {status:"denied"};
  const expected=createHmac("sha256",secret).update(raw).digest();
  if(!timingSafeEqual(expected,Buffer.from(signature.slice(7),"hex")))return {status:"denied"};
  let body;
  try{body=JSON.parse(raw.toString("utf8"));}catch{return {status:"unsupported"};}
  if(body?.object!=="whatsapp_business_account"||!Array.isArray(body.entry)||body.entry.length!==1)return {status:"unsupported"};
  const entry=body.entry[0];
  if(!Array.isArray(entry?.changes)||entry.changes.length!==1)return {status:"unsupported"};
  const change=entry.changes[0],v=change?.value;
  if(change?.field!=="messages"||v?.messaging_product!=="whatsapp"||!Array.isArray(v.messages)||v.messages.length!==1||v.statuses)return {status:"unsupported"};
  const m=v.messages[0],account=entry.id,number=v.metadata?.phone_number_id;
  if(![account,number].every(x=>typeof x==="string"&&/^[0-9]{1,32}$/.test(x))||typeof m?.from!=="string"||!/^[1-9][0-9]{6,14}$/.test(m.from)||typeof m.id!=="string"||!/^wamid\.[A-Za-z0-9_+=/-]{1,240}$/.test(m.id)||m.type!=="text"||typeof m.text?.body!=="string"||!m.text.body.trim()||m.text.body.length>4000)return {status:"unsupported"};
  try{
   const binding=await lookupBinding(Object.freeze({account,number,sender:m.from}));
   if(binding?.active!==true||binding.consent!==true||!Number.isSafeInteger(binding.tenantId)||binding.tenantId<1)return {status:"denied"};
   const result=await recordInbound(Object.freeze({account,number,sender:m.from,tenantId:binding.tenantId,messageId:m.id,text:m.text.body}));
   return {status:result==="recorded"?"recorded":result==="duplicate"?"duplicate":"denied"};
  }catch{return {status:"unavailable"};}
 };
}
module.exports={createWhatsAppIngress,inactiveIngress:createWhatsAppIngress()};
