"use strict";
// Read existing metering only. No new retention or raw identifiers returned.
// A request may exist without metering and vice versa. Never equate metering
// with completed conversation or a recorded request with a confirmed booking.
function createCallHistory(query){
 return async function history(req,res){
  res.set("Cache-Control","no-store");
  const tenant=req.tenant_id;
  if(!Number.isSafeInteger(tenant)||tenant<1||req.role!=="business")return res.status(401).json({ok:false,error:"unauthorized"});
  if(Object.keys(req.query||{}).length)return res.status(400).json({ok:false,error:"unsupported_query"});
  try{
   const {rows}=await query(`SELECT a.created_at AT TIME ZONE 'UTC' AS recorded_at,
      a.quantity::text AS voice_seconds,r.id::text AS request_id,r.workflow_id,r.intent,
      CASE WHEN r.id IS NULL THEN 'no_recorded_request' ELSE 'request_recorded' END AS request_status
      FROM public.analytics_events a
      LEFT JOIN public.aca_customer_requests r ON r.tenant_id=a.tenant_id AND r.call_sid=a.meta->>'event_id'
      WHERE a.tenant_id=$1 AND a.event_type='ACA_VERIFIED_USAGE' AND a.unit='voice_seconds'
        AND a.meta->>'event_id' ~ '^CA[0-9a-fA-F]{32}$'
        AND a.quantity>0
      ORDER BY a.created_at DESC,a.id DESC LIMIT 100`,[tenant]);
   return res.json({ok:true,coverage:"metered_calls_only",calls:rows.map(r=>({
    recordedAt:r.recorded_at,voiceSeconds:r.voice_seconds,requestId:r.request_id,
    workflow:r.workflow_id,intent:r.intent,requestStatus:r.request_status
   }))});
  }catch{return res.status(503).json({ok:false,error:"history_unavailable"});}
 };
}
module.exports={createCallHistory};
