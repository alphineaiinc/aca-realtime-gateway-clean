"use strict";
const {validateWorkflowSchema}=require("../voice/clusterSchemaLoader");
const {computeWorkflowState}=require("../voice/workflowStateEngine");
// Offline composition only. No provider calls, no booking or confirmation inferred.
// Trusted extractor is injected server-side; failure rolls back pending work.
function createWhatsAppProcessor({pool,enabled=false,extract}={}){
 return async function processOne(tenantId){
  if(enabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(tenantId)||tenantId<1||typeof extract!=="function")return {status:"denied"};
  const c=await pool.connect();
  try{
   await c.query("BEGIN");
   const {rows}=await c.query(`SELECT i.* FROM public.aca_whatsapp_inbound i WHERE i.tenant_id=$1 AND i.state='pending' ORDER BY recorded_at,message_id LIMIT 1 FOR UPDATE SKIP LOCKED`,[tenantId]);
   const m=rows[0];if(!m){await c.query("COMMIT");return {status:"empty"};}
   const auth=await c.query(`SELECT b.tenant_id FROM public.aca_whatsapp_bindings b JOIN public.aca_whatsapp_consents s USING(account_id,number_id,tenant_id) WHERE b.account_id=$1 AND b.number_id=$2 AND b.tenant_id=$3 AND s.sender=$4 AND b.active AND s.active AND s.verified_at IS NOT NULL FOR SHARE OF b,s`,[m.account_id,m.number_id,tenantId,m.sender]);
   if(auth.rowCount!==1){await c.query("UPDATE public.aca_whatsapp_inbound SET state='denied',pending_text=NULL WHERE account_id=$1 AND message_id=$2",[m.account_id,m.message_id]);await c.query("COMMIT");return {status:"denied"};}
   const config=await c.query(`SELECT d.schema_json,c.workflow_id,c.workflow_version FROM public.tenant_workflow_configs c JOIN public.voice_workflow_definitions d ON d.workflow_id=c.workflow_id AND d.version=c.workflow_version WHERE c.tenant_id=$1 AND c.is_active AND d.is_active FOR SHARE OF c,d`,[tenantId]);
   if(config.rowCount!==1)throw Error("WORKFLOW_UNAVAILABLE");
   const row=config.rows[0],schema=validateWorkflowSchema(row.schema_json);
   if(schema.cluster_id!==row.workflow_id||schema.version!==row.workflow_version)throw Error("WORKFLOW_MISMATCH");
   const extraction=await extract(Object.freeze({tenantId,text:m.pending_text,schema:JSON.parse(JSON.stringify(schema))}));
   const state=computeWorkflowState({clusterSchema:schema,session:{},extraction});
   // Pending text remains available for authorized staff review; no implied customer confirmation.
   await c.query("UPDATE public.aca_whatsapp_inbound SET state='staff_review',workflow_id=$3,workflow_version=$4,workflow_status=$5 WHERE account_id=$1 AND message_id=$2",[m.account_id,m.message_id,row.workflow_id,row.workflow_version,state.workflowStatus]);
   await c.query("COMMIT");return {status:"staff_review"};
  }catch{try{await c.query("ROLLBACK")}catch{}return {status:"unavailable"};}finally{c.release();}
 };
}
module.exports={createWhatsAppProcessor};
