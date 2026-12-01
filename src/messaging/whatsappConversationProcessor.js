"use strict";
const {randomBytes}=require("node:crypto");
const {searchTenantEmbedding}=require("./sharedTenantEmbedding");
const {validateWorkflowSchema}=require("../voice/clusterSchemaLoader");
const {computeWorkflowState}=require("../voice/workflowStateEngine");
// Synthetic-only synchronous extraction: no network callback or provider client.
function createWhatsAppConversationProcessor({pool,syntheticEnabled=false,extract,fixtureEmbedding}={}){
 return async function processOne(tenantId){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(tenantId)||tenantId<1||typeof extract!=="function")return {status:"denied"};
  let c;
  try{
   c=await pool.connect();await c.query("BEGIN");await c.query("SET LOCAL statement_timeout='3000ms'; SET LOCAL lock_timeout='1000ms'; SET LOCAL idle_in_transaction_session_timeout='5000ms'");
   const result=await c.query("SELECT * FROM public.aca_whatsapp_inbound WHERE tenant_id=$1 AND state='pending' ORDER BY recorded_at,message_id LIMIT 1 FOR UPDATE",[tenantId]);
   const m=result.rows[0];if(!m){await c.query("COMMIT");return {status:"empty"};}
   const key=[m.account_id,m.number_id,tenantId,m.sender];
   const auth=await c.query("SELECT b.tenant_id FROM public.aca_whatsapp_bindings b JOIN public.aca_whatsapp_consents s USING(account_id,number_id,tenant_id) WHERE b.account_id=$1 AND b.number_id=$2 AND b.tenant_id=$3 AND s.sender=$4 AND b.active AND s.active AND s.verified_at IS NOT NULL FOR UPDATE OF s,b",key);
   if(auth.rowCount!==1){await c.query("UPDATE public.aca_whatsapp_inbound SET state='denied',pending_text=NULL WHERE account_id=$1 AND message_id=$2",[m.account_id,m.message_id]);await c.query("COMMIT");return {status:"denied"};}
   const cfg=await c.query("SELECT d.schema_json,c.workflow_id,c.workflow_version FROM public.tenant_workflow_configs c JOIN public.voice_workflow_definitions d ON d.workflow_id=c.workflow_id AND d.version=c.workflow_version WHERE c.tenant_id=$1 AND c.is_active AND d.is_active FOR SHARE OF c,d",[tenantId]);
   if(cfg.rowCount!==1)throw Error("WORKFLOW_UNAVAILABLE");
   const row=cfg.rows[0],schema=validateWorkflowSchema(row.schema_json);
   if(schema.cluster_id!==row.workflow_id||schema.version!==row.workflow_version)throw Error("WORKFLOW_MISMATCH");
   const previous=(await c.query("SELECT * FROM public.aca_whatsapp_conversations WHERE account_id=$1 AND number_id=$2 AND tenant_id=$3 AND sender=$4 FOR UPDATE",key)).rows[0];
   const same=previous&&previous.workflow_id===row.workflow_id&&previous.workflow_version===row.workflow_version;
   let reply,status="staff_review",intent=null,slots={},code=null,escalate=false;
   const text=m.pending_text.trim();
   const confirmation= same && previous.confirmation_code && text==="CONFIRM "+previous.confirmation_code;
   const current=confirmation && (await c.query(
    "SELECT confirmation_expires_at > clock_timestamp() AS valid FROM public.aca_whatsapp_conversations WHERE account_id=$1 AND number_id=$2 AND tenant_id=$3 AND sender=$4",key
   )).rows[0].valid;
   if(current){
    // No automatic scheduling action or inferred booking.
    if(schema.scheduling?.intents?.[previous.intent])throw Error("SCHEDULING_REVIEW_REQUIRED");
    const checked=computeWorkflowState({clusterSchema:schema,session:{active_intent:previous.intent,slots:previous.slots},extraction:{}});
    if(!checked.intent||checked.nextMissingSlot||!checked.confirmationPending)throw Error("INVALID_CONFIRMATION");
    const allowed=[...checked.intentSchema.required_slots,...checked.intentSchema.optional_slots];
    const details=Object.fromEntries(allowed.filter(k=>Object.hasOwn(checked.slots,k)).map(k=>[k,checked.slots[k]]));
    if(Object.values(details).some(v=>!(typeof v==="string"&&v.trim()&&v.length<=4000)&&!(typeof v==="number"&&Number.isFinite(v))))throw Error("INVALID_DETAILS");
    // Evaluation records are isolated from the shared customer request and dispatch outbox.
    const saved=await c.query(`INSERT INTO public.aca_whatsapp_request_owners
     (account_id,number_id,tenant_id,sender,confirmation_message_id,workflow_id,workflow_version,intent,details)
     SELECT account_id,number_id,tenant_id,sender,$5,workflow_id,workflow_version,$6,$7::jsonb
     FROM public.aca_whatsapp_conversations
     WHERE account_id=$1 AND number_id=$2 AND tenant_id=$3 AND sender=$4
       AND confirmation_expires_at>clock_timestamp()`,[...key,m.message_id,checked.intent,JSON.stringify(details)]);
    if(saved.rowCount!==1)throw Error("CONFIRMATION_EXPIRED");
    reply="Your request has been recorded. Fulfillment is not confirmed.";status="confirmed";
   }else if(/^CONFIRM\s/i.test(text)){
    reply="Confirmation expired or invalid. Please review your request again.";
    intent=same?previous.intent:null;slots=same?previous.slots:{};
   }else{
    const kb=await c.query("SELECT answer FROM public.kb_entries WHERE tenant_id=$1 AND lower(query_text)=lower($2) ORDER BY id LIMIT 2",[tenantId,text]);
    if(kb.rows.length===1&&typeof kb.rows[0].answer==="string"&&kb.rows[0].answer.length<=4000&&kb.rows[0].answer.trim()){reply=kb.rows[0].answer;intent=same?previous.intent:null;slots=same?previous.slots:{};}
    else{
     // Synthetic vectors only; no live embedding provider within the transaction.
     let semantic=null;
     if(typeof fixtureEmbedding==="function"&&(!same||!previous.intent)){
      const vector=fixtureEmbedding(text);
      if(vector!==null&&vector!==undefined){
       const matches=await searchTenantEmbedding({query:c.query.bind(c),tenantId,embedding:vector,topK:2});
       // A match is evidence for staff review, not permission to invent a booking or auto-answer.
       if(matches.length&&typeof matches[0].content==="string"&&matches[0].content.trim()&&matches[0].content.length<=4000)semantic=matches[0].content;
      }
     }
     if(semantic!==null){reply="Related business information: "+semantic; if(reply.length>4000)throw Error("INVALID_REPLY");}
     else{
     const extraction=extract(Object.freeze({tenantId,text,schema:JSON.parse(JSON.stringify(schema))}));
     if(!extraction||typeof extraction.then==="function")throw Error("SYNC_FIXTURE_REQUIRED");
     const state=computeWorkflowState({clusterSchema:schema,session:same?{active_intent:previous.intent,slots:previous.slots}:{},extraction});
     intent=state.intent;slots=state.slots;
     if(state.handoffRequired||!intent){reply="Your message needs staff review.";escalate=true;}
     else if(state.nextMissingSlot){reply=schema.intake_profile.slotQuestions[state.nextMissingSlot];}
     else if(state.confirmationPending&&!schema.scheduling?.intents?.[intent]){
      code=randomBytes(12).toString("hex");
      reply="Review your request: "+JSON.stringify(state.confirmationSlots)+". Reply CONFIRM "+code+" to record it.";
     }else{reply="Your request needs staff review.";escalate=true;}
     }
    }
   }
   if(typeof reply!=="string"||!reply.length||reply.length>4000)throw Error("INVALID_REPLY");
   await c.query("INSERT INTO public.aca_whatsapp_conversations(account_id,number_id,tenant_id,sender,workflow_id,workflow_version,intent,slots,confirmation_code,confirmation_expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,CASE WHEN $9::text IS NULL THEN NULL ELSE clock_timestamp()+interval '10 minutes' END) ON CONFLICT(account_id,number_id,tenant_id,sender) DO UPDATE SET workflow_id=EXCLUDED.workflow_id,workflow_version=EXCLUDED.workflow_version,intent=EXCLUDED.intent,slots=EXCLUDED.slots,confirmation_code=EXCLUDED.confirmation_code,confirmation_expires_at=EXCLUDED.confirmation_expires_at,updated_at=now()",[...key,row.workflow_id,row.workflow_version,intent,JSON.stringify(slots),code]);
   await c.query("INSERT INTO public.aca_whatsapp_replies(account_id,message_id,tenant_id,body) VALUES($1,$2,$3,$4)",[m.account_id,m.message_id,tenantId,reply]);
   await c.query("UPDATE public.aca_whatsapp_inbound SET state='staff_review',workflow_id=$3,workflow_version=$4,workflow_status=$5 WHERE account_id=$1 AND message_id=$2",[m.account_id,m.message_id,row.workflow_id,row.workflow_version,status]);
   if(escalate)await c.query("INSERT INTO public.aca_whatsapp_escalations(account_id,message_id,tenant_id) VALUES($1,$2,$3)",[m.account_id,m.message_id,tenantId]);
   await c.query("COMMIT");return {status};
  }catch{if(c)try{await c.query("ROLLBACK")}catch{}return {status:"unavailable"};}finally{if(c)c.release();}
 };
}
module.exports={createWhatsAppConversationProcessor};
