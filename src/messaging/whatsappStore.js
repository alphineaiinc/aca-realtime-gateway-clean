"use strict";
function createWhatsAppStore(pool){
 return Object.freeze({
 async lookupBinding({account,number,sender}){
  const r=await pool.query(`SELECT b.tenant_id FROM public.aca_whatsapp_bindings b JOIN public.aca_whatsapp_consents c USING(account_id,number_id,tenant_id)
   WHERE b.account_id=$1 AND b.number_id=$2 AND c.sender=$3 AND b.active AND c.active AND c.verified_at IS NOT NULL`,[account,number,sender]);
  return r.rows.length===1?{tenantId:r.rows[0].tenant_id,active:true,consent:true}:null;
 },
 async recordInbound({account,number,sender,tenantId,messageId,text}){
  const c=await pool.connect();
  try{
   await c.query("BEGIN");
   const permitted=await c.query(`SELECT b.tenant_id FROM public.aca_whatsapp_bindings b JOIN public.aca_whatsapp_consents s USING(account_id,number_id,tenant_id)
    WHERE b.account_id=$1 AND b.number_id=$2 AND b.tenant_id=$3 AND s.sender=$4 AND b.active AND s.active AND s.verified_at IS NOT NULL FOR SHARE OF b,s`,[account,number,tenantId,sender]);
   if(permitted.rowCount!==1){await c.query("ROLLBACK");return "denied";}
   const r=await c.query("INSERT INTO public.aca_whatsapp_inbound(account_id,message_id,number_id,tenant_id,sender,pending_text) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING message_id",[account,messageId,number,tenantId,sender,text]);
   await c.query("COMMIT");return r.rowCount===1?"recorded":"duplicate";
  }catch(e){try{await c.query("ROLLBACK")}catch{}throw e;}finally{c.release();}
 }
 });
}
module.exports={createWhatsAppStore};
