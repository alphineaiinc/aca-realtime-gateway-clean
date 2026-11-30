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
   if(x.kind!=="synthetic_restore_content_ledger"||x.checkpoint!==expectedCheckpoint||!Number.isSafeInteger(x.tenantId)||x.tenantId!==expectedTenantId||!Array.isArray(x.entries)||x.entries.length>100||!Array.isArray(x.contentEntries)||x.contentEntries.length>100)return {status:"denied"};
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
   const queries={
    inbound: "UPDATE public.aca_whatsapp_inbound i SET pending_text=NULL,state='denied' FROM public.aca_retention_fixture_message_hold h WHERE i.tenant_id=$1 AND i.account_id=$2 AND i.message_id=$3 AND i.recorded_at=$4::timestamptz AND h.tenant_id=i.tenant_id AND h.account_id=i.account_id AND h.message_id=i.message_id AND h.hold_status='clear' AND i.state IN ('pending','denied')",
    request: "UPDATE public.aca_customer_requests q SET details='{}'::jsonb FROM public.aca_retention_fixture_request_closure h WHERE q.tenant_id=$1 AND q.id=$2::bigint AND q.created_at=$4::timestamptz AND $3::text='' AND q.channel='whatsapp' AND h.tenant_id=q.tenant_id AND h.request_id=q.id AND h.hold_status='clear'",
    confirmation: "UPDATE public.aca_whatsapp_conversations v SET confirmation_code=NULL,confirmation_expires_at=NULL FROM public.aca_retention_fixture_conversation_closure h WHERE v.tenant_id=$1 AND v.account_id=$2 AND v.number_id=$3 AND v.updated_at=$4::timestamptz AND v.sender=$5 AND h.tenant_id=v.tenant_id AND h.account_id=v.account_id AND h.number_id=v.number_id AND h.sender=v.sender AND h.observed_updated_at=v.updated_at AND h.hold_status='clear'",
    slots: "UPDATE public.aca_whatsapp_conversations v SET slots='{}'::jsonb,intent=NULL FROM public.aca_retention_fixture_conversation_closure h WHERE v.tenant_id=$1 AND v.account_id=$2 AND v.number_id=$3 AND v.updated_at=$4::timestamptz AND v.sender=$5 AND h.tenant_id=v.tenant_id AND h.account_id=v.account_id AND h.number_id=v.number_id AND h.sender=v.sender AND h.observed_updated_at=v.updated_at AND h.hold_status='clear'"
   };
   await c.query("LOCK TABLE public.aca_retention_fixture_content_ledger,public.aca_retention_fixture_message_hold,public.aca_retention_fixture_request_closure,public.aca_retention_fixture_conversation_closure IN SHARE ROW EXCLUSIVE MODE");
   const contentSeen=new Set();
   for(const e of x.contentEntries){
    if(!e||!Object.hasOwn(queries,e.kind)||!Array.isArray(e.identity)||typeof e.revision!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(e.revision)||!Number.isFinite(Date.parse(e.revision)))throw Error("content identity");
    const ids=e.identity;
    const numeric=v=>typeof v==="string"&&/^\d{1,32}$/.test(v);
    const valid=e.kind==="request"?ids.length===1&&typeof ids[0]==="string"&&/^[1-9]\d{0,18}$/.test(ids[0]):e.kind==="inbound"?ids.length===2&&numeric(ids[0])&&typeof ids[1]==="string"&&/^wamid\.[A-Za-z0-9_.=-]{1,200}$/.test(ids[1]):ids.length===3&&ids.every(numeric);
    if(!valid)throw Error("content identity");
    const canonical=(await c.query("SELECT to_char($1::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS revision",[e.revision])).rows[0].revision;
    const k=JSON.stringify([e.kind,ids,canonical]);if(contentSeen.has(k))throw Error("duplicate content");contentSeen.add(k);
    const args=[x.tenantId,ids[0],ids[1]||"",e.revision];if(ids.length===3)args.push(ids[2]);
    const r=await c.query(queries[e.kind],args);if(r.rowCount!==1)throw Error("content revision or hold");
    await c.query("INSERT INTO public.aca_retention_fixture_content_ledger(tenant_id,record_kind,identity,revision) VALUES($1,$2,$3::jsonb,$4) ON CONFLICT DO NOTHING",[x.tenantId,e.kind,JSON.stringify(ids),e.revision]);
   }
   const contentLocal=await c.query("SELECT record_kind,identity,to_char(revision AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS revision FROM public.aca_retention_fixture_content_ledger WHERE tenant_id=$1",[x.tenantId]);
   if(contentLocal.rows.some(r=>!contentSeen.has(JSON.stringify([r.record_kind,r.identity,r.revision]))))throw Error("incomplete content ledger");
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
   await c.query("COMMIT");return {status:"reconciled_fixture",checkpoint:x.checkpoint,count:x.entries.length+x.contentEntries.length};
  }catch{if(c)try{await c.query("ROLLBACK")}catch{}return {status:"denied"};}finally{if(c)c.release();}
 };
}
module.exports={createRestoreFixture};
