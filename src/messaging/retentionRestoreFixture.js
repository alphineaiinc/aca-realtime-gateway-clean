"use strict";
const {verify,createHash}=require("node:crypto");
// Offline fixture only. The expected checkpoint and public key must originate outside the restored database.
function createRestoreFixture({pool,syntheticEnabled=false,publicKey,expectedCheckpoint,expectedTenantId,expectedDigest}={}){
 return async function reconcile({raw,signature}={}){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(expectedTenantId)||expectedTenantId<1||typeof expectedDigest!=="string"||!(/^[a-f0-9]{64}$/).test(expectedDigest)||!publicKey||!Number.isSafeInteger(expectedCheckpoint)||expectedCheckpoint<1||!Buffer.isBuffer(raw)||raw.length>262144||!Buffer.isBuffer(signature))return {status:"denied"};
  let c;
  try{
   if(createHash("sha256").update(raw).digest("hex")!==expectedDigest||!verify(null,raw,publicKey,signature))return {status:"denied"};
   const x=JSON.parse(raw.toString("utf8"));
   if(x.kind!=="synthetic_restore_reply_ledger"||x.checkpoint!==expectedCheckpoint||!Number.isSafeInteger(x.tenantId)||x.tenantId!==expectedTenantId||!Array.isArray(x.entries)||x.entries.length>100)return {status:"denied"};
   const seen=new Set();
   for(const e of x.entries){
    if(!e||typeof e.accountId!=="string"||!/^\d{1,32}$/.test(e.accountId)||typeof e.messageId!=="string"||!/^wamid\.[A-Za-z0-9_.=-]{1,200}$/.test(e.messageId))return {status:"denied"};
    const k=JSON.stringify([e.accountId,e.messageId]);if(seen.has(k))return {status:"denied"};seen.add(k);
   }
   c=await pool.connect();await c.query("BEGIN");
   await c.query("SET LOCAL statement_timeout='3000ms'; SET LOCAL lock_timeout='1000ms'");
   const policy=(await c.query("SELECT enabled,hold_status FROM public.aca_retention_fixture_policy WHERE tenant_id=$1 FOR UPDATE",[x.tenantId])).rows[0];
   if(!policy||!policy.enabled||policy.hold_status!=="clear")throw Error("policy");
   const prior=(await c.query("SELECT checkpoint,digest FROM public.aca_retention_fixture_restore_receipt WHERE tenant_id=$1 FOR UPDATE",[x.tenantId])).rows[0];
   if(prior&&(BigInt(prior.checkpoint)>BigInt(expectedCheckpoint)||(BigInt(prior.checkpoint)===BigInt(expectedCheckpoint)&&prior.digest!==expectedDigest)))throw Error("checkpoint conflict");
   // A reply-only envelope cannot attest recovery of other cleared record categories.
   const other=await c.query("SELECT 1 FROM public.aca_retention_fixture_content_ledger WHERE tenant_id=$1 LIMIT 1",[x.tenantId]);
   if(other.rowCount!==0)throw Error("non-reply reconciliation required");
   const local=await c.query("SELECT account_id,message_id FROM public.aca_retention_fixture_tombstones WHERE tenant_id=$1",[x.tenantId]);
   if(local.rows.some(r=>!seen.has(JSON.stringify([r.account_id,r.message_id]))))throw Error("incomplete ledger");
   for(const e of x.entries){
    const args=[x.tenantId,e.accountId,e.messageId];
    const r=await c.query("SELECT r.body,h.hold_status FROM public.aca_whatsapp_replies r JOIN public.aca_retention_fixture_message_hold h USING(tenant_id,account_id,message_id) WHERE r.tenant_id=$1 AND r.account_id=$2 AND r.message_id=$3 FOR UPDATE OF r,h",args);
    if(r.rowCount!==1||r.rows[0].hold_status!=="clear")throw Error("identity or hold");
    await c.query("UPDATE public.aca_whatsapp_replies SET body=NULL,content_cleared_at=COALESCE(content_cleared_at,now()) WHERE tenant_id=$1 AND account_id=$2 AND message_id=$3",args);
    await c.query("INSERT INTO public.aca_retention_fixture_tombstones(tenant_id,account_id,message_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",args);
   }
   await c.query("INSERT INTO public.aca_retention_fixture_restore_receipt(tenant_id,checkpoint,digest) VALUES($1,$2,$3) ON CONFLICT(tenant_id) DO UPDATE SET checkpoint=EXCLUDED.checkpoint,digest=EXCLUDED.digest,reconciled_at=now()",[x.tenantId,expectedCheckpoint,expectedDigest]);
   await c.query("COMMIT");return {status:"reconciled_fixture",checkpoint:x.checkpoint,count:x.entries.length};
  }catch{if(c)try{await c.query("ROLLBACK")}catch{}return {status:"denied"};}finally{if(c)c.release();}
 };
}
module.exports={createRestoreFixture};
