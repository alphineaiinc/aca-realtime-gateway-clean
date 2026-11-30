"use strict";
const {verifiedBusiness}=require("../security/verifiedBusinessMiddleware");
const ingressRateLimit=require("../security/ingressLimit").ingressLimit({max:60});
const {rateLimit}=require("express-rate-limit");
const staffRateLimit=rateLimit({windowMs:60000,limit:60,standardHeaders:"draft-7",legacyHeaders:false});
// Unmounted by default; never expose message content or sender identifiers here.
function createStaffOverview(query){
 return async function overview(req,res){
  res.set("Cache-Control","no-store");
  if(req.role!=="business"||!Number.isSafeInteger(req.tenant_id)||req.tenant_id<1)return res.status(401).json({ok:false});
  if(Object.keys(req.query||{}).length)return res.status(400).json({ok:false});
  try{
   const r=await query("SELECT e.escalation_id::text AS id,e.created_at,i.workflow_id,i.workflow_status,CASE WHEN e.resolved_at IS NOT NULL THEN 'resolved' WHEN e.assigned_to IS NOT NULL THEN 'assigned' ELSE 'open' END AS handoff_status FROM public.aca_whatsapp_escalations e JOIN public.aca_whatsapp_inbound i USING(account_id,message_id,tenant_id) WHERE e.tenant_id=$1 ORDER BY e.created_at DESC LIMIT 100",[req.tenant_id]);
   return res.json({ok:true,escalations:r.rows});
  }catch{return res.status(503).json({ok:false});}
 };
}
function createStaffRouter({query,enabled=false}={}){
 const router=require("express").Router();
 if(enabled===true)router.get("/",ingressRateLimit,staffRateLimit,verifiedBusiness,createStaffOverview(query));
 return router;
}
module.exports={createStaffOverview,createStaffRouter};
