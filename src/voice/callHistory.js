"use strict";
// Read existing metering only. No new retention or raw identifiers returned.
// Metering is not conversation completion or a confirmed business outcome.
function createCallHistory(query){
 return async function history(req,res){
  res.set("Cache-Control","no-store");
  const tenant=req.verifiedTenantId;
  if(!Number.isSafeInteger(tenant)||tenant<1)return res.status(401).json({ok:false,error:"unauthorized"});
  if(Object.keys(req.query||{}).length)return res.status(400).json({ok:false,error:"unsupported_query"});
  try{
   const {rows}=await query(`WITH metered_calls AS (
      SELECT tenant_id,meta->>'event_id' AS event_id,
        MAX(created_at) AS created_at,
        MAX(id) AS latest_id,
        CASE WHEN COUNT(DISTINCT quantity)=1
          THEN MIN(quantity)::text ELSE NULL END AS voice_seconds
      FROM public.analytics_events
      WHERE tenant_id=$1
        AND event_type='ACA_VERIFIED_USAGE'
        AND unit='voice_seconds'
        AND meta->>'event_id' ~ '^CA[0-9a-fA-F]{32}$'
        AND quantity>0
      GROUP BY tenant_id,meta->>'event_id'
    )
    SELECT a.created_at AT TIME ZONE 'UTC' AS recorded_at,
      a.voice_seconds,r.id::text AS request_id,r.workflow_id,r.intent,
      CASE WHEN r.id IS NULL THEN 'no_recorded_request'
        ELSE 'request_recorded' END AS request_status
    FROM metered_calls a
    LEFT JOIN public.aca_customer_requests r
      ON r.tenant_id=a.tenant_id AND r.call_sid=a.event_id
    ORDER BY a.created_at DESC,a.latest_id DESC LIMIT 100`,[tenant]);
   return res.json({ok:true,coverage:"metered_calls_only",calls:rows.map(r=>({
    recordedAt:r.recorded_at,voiceSeconds:r.voice_seconds,requestId:r.request_id,
    workflow:r.workflow_id,intent:r.intent,requestStatus:r.request_status
   }))});
  }catch{return res.status(503).json({ok:false,error:"history_unavailable"});}
 };
}
module.exports={createCallHistory};
