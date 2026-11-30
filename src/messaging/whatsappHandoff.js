"use strict";
const {verifiedBusiness}=require("../security/verifiedBusinessMiddleware");
const ingressRateLimit=require("../security/ingressLimit").ingressLimit({max:60});
const {rateLimit}=require("express-rate-limit");
const staffRateLimit=rateLimit({windowMs:60000,limit:60,standardHeaders:"draft-7",legacyHeaders:false});
// Unmounted by default. Existing business identity is the only assignee authority.
function createHandoffHandler(query,action){
 return async function(req,res){
  res.set("Cache-Control","no-store");
  const tenant=req.tenant_id,actor=req.jwt_payload?.sub,id=req.params.id;
  if(req.role!=="business"||!Number.isSafeInteger(tenant)||tenant<1||typeof actor!=="string"||!actor.length)return res.sendStatus(401);
  if(!/^[1-9][0-9]{0,18}$/.test(id)||Object.keys(req.query||{}).length||Object.keys(req.body||{}).length)return res.sendStatus(400);
  try{
   const change=action==="assign"?"assigned_to=$3":"resolved_at=now()";
   const guard=action==="assign"?"e.assigned_to IS NULL":"e.assigned_to=$3";
   const r=await query(`UPDATE public.aca_whatsapp_escalations e SET ${change} WHERE e.tenant_id=$1 AND e.escalation_id=$2 AND e.resolved_at IS NULL AND ${guard}
     AND EXISTS (SELECT 1 FROM public.aca_business_identities b WHERE b.tenant_id=$1 AND b.email=$3 AND b.is_active)
     RETURNING escalation_id::text,resolved_at`,[tenant,id,actor]);
   return r.rowCount===1?res.json({ok:true,escalation:r.rows[0]}):res.sendStatus(409);
  }catch{return res.sendStatus(503);}
 };
}
function createHandoffRouter({query,syntheticEnabled=false}={}){
 const router=require("express").Router();
 if(syntheticEnabled===true){
  router.post("/:id/assign",ingressRateLimit,staffRateLimit,verifiedBusiness,createHandoffHandler(query,"assign"));
  router.post("/:id/resolve",ingressRateLimit,staffRateLimit,verifiedBusiness,createHandoffHandler(query,"resolve"));
 }
 return router;
}
module.exports={createHandoffRouter,createHandoffHandler};
