"use strict";
const {randomUUID,createHmac,timingSafeEqual}=require("node:crypto");
// Synthetic observation ledger only. No sender, transport callback or provider client.
function createDeliveryFixture({pool,syntheticEnabled=false,expectedTenantId,expectedCheckpoint,expectedDigest,fixtureKey}={}){
 const enabled=syntheticEnabled===true&&typeof fixtureKey==="string"&&fixtureKey.length>=32;
 const valid=x=>x&&Number.isSafeInteger(x.tenantId)&&x.tenantId>0&&typeof x.account==="string"&&/^[0-9]{1,32}$/.test(x.account)&&typeof x.messageId==="string"&&/^wamid\.[A-Za-z0-9_+=/-]{1,240}$/.test(x.messageId);
 const ids=x=>[x.account,x.messageId,x.tenantId];
 async function reserve(x){
  if(!enabled)return {status:"disabled"};if(!valid(x)||x.tenantId!==expectedTenantId||!Number.isSafeInteger(expectedTenantId)||expectedTenantId<1||!Number.isSafeInteger(expectedCheckpoint)||expectedCheckpoint<1||typeof expectedDigest!=="string"||!/^[a-f0-9]{64}$/.test(expectedDigest))return {status:"denied"};
  try{
   const id=randomUUID();
   const r=await pool.query(`INSERT INTO public.aca_whatsapp_delivery_fixture(account_id,message_id,tenant_id,reservation_id,state)
    SELECT r.account_id,r.message_id,r.tenant_id,$4,'reserved' FROM public.aca_whatsapp_replies r
    JOIN public.aca_whatsapp_inbound i USING(account_id,message_id,tenant_id)
    JOIN public.aca_whatsapp_bindings b USING(account_id,number_id,tenant_id)
    JOIN public.aca_whatsapp_consents s ON s.account_id=i.account_id AND s.number_id=i.number_id AND s.tenant_id=i.tenant_id AND s.sender=i.sender
    WHERE r.account_id=$1 AND r.message_id=$2 AND r.tenant_id=$3 AND r.state='disabled' AND r.body IS NOT NULL AND b.active AND s.active AND s.verified_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM public.aca_retention_fixture_restore_receipt g JOIN public.aca_retention_fixture_policy p USING(tenant_id) WHERE g.tenant_id=r.tenant_id AND g.checkpoint=$5 AND g.digest=$6 AND p.enabled AND p.hold_status='clear')
    AND NOT EXISTS(SELECT 1 FROM public.aca_retention_fixture_tombstones t WHERE t.tenant_id=r.tenant_id AND t.account_id=r.account_id AND t.message_id=r.message_id)
    ON CONFLICT(account_id,message_id) DO NOTHING RETURNING reservation_id`,[...ids(x),id,expectedCheckpoint,expectedDigest]);
   return r.rowCount===1?{status:"reserved",reservationId:id}:{status:"denied"};
  }catch{return {status:"unavailable"};}
 }
 async function markUncertain(x){
  if(!enabled)return {status:"disabled"};if(!valid(x))return {status:"denied"};
  try{const r=await pool.query("UPDATE public.aca_whatsapp_delivery_fixture SET state='uncertain' WHERE account_id=$1 AND message_id=$2 AND tenant_id=$3 AND reservation_id=$4 AND state='reserved'",[...ids(x),x.reservationId]);return {status:r.rowCount===1?"uncertain":"denied"};}catch{return {status:"unavailable"};}
 }
 async function observe(raw,signature){
  if(!enabled)return {status:"disabled"};
  if(!Buffer.isBuffer(raw)||raw.length>4096||typeof signature!=="string"||!/^sha256=[a-f0-9]{64}$/.test(signature))return {status:"denied"};
  if(!timingSafeEqual(createHmac("sha256",fixtureKey).update(raw).digest(),Buffer.from(signature.slice(7),"hex")))return {status:"denied"};
  try{
   const x=JSON.parse(raw.toString("utf8"));
   if(!valid(x)||x.kind!=="synthetic_delivery_observation"||typeof x.observationId!=="string"||!/^fixture_[a-zA-Z0-9_-]{1,100}$/.test(x.observationId)||!["acknowledged","not_delivered"].includes(x.outcome))return {status:"denied"};
   const r=await pool.query("UPDATE public.aca_whatsapp_delivery_fixture SET state=$5,observation_id=$6,terminal_observed_at=now() WHERE account_id=$1 AND message_id=$2 AND tenant_id=$3 AND reservation_id=$4 AND state IN ('reserved','uncertain') RETURNING state",[...ids(x),x.reservationId,x.outcome,x.observationId]);
   return {status:r.rowCount===1?r.rows[0].state:"denied"};
  }catch{return {status:"denied"};}
 }
 return Object.freeze({reserve,markUncertain,observe});
}
module.exports={createDeliveryFixture};
