"use strict";
// Only persisted request metadata is exposed here. No transcript, call SID,
// contact details, inferred booking state or free-text notes.
function createRequestOverview(query){
 return async function overview(req,res){
  res.set("Cache-Control","no-store");
  const tenant=req.tenant_id;
  if(!Number.isSafeInteger(tenant)||tenant<1||req.role!=="business")return res.status(401).json({ok:false,error:"unauthorized"});
  if(Object.keys(req.query||{}).length)return res.status(400).json({ok:false,error:"unsupported_query"});
  try{
   const {rows}=await query(`SELECT r.id::text AS id,r.workflow_id,r.intent,r.created_at,
      CASE WHEN o.delivered_at IS NOT NULL THEN 'notification_recorded' ELSE 'notification_unconfirmed' END AS notification_status
      FROM public.aca_customer_requests r
      LEFT JOIN public.aca_request_outbox o ON o.request_id=r.id AND o.tenant_id=r.tenant_id
      WHERE r.tenant_id=$1 ORDER BY r.id DESC LIMIT 100`,[tenant]);
   return res.json({ok:true,coverage:"recorded_requests_only",requests:rows.map(r=>({
     id:r.id,workflow:r.workflow_id,intent:r.intent,recordedAt:r.created_at,
     status:"request_recorded",notificationStatus:r.notification_status
   }))});
  }catch{return res.status(503).json({ok:false,error:"overview_unavailable"});}
 };
}
module.exports={createRequestOverview};
