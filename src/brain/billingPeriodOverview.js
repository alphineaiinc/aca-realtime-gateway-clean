"use strict";
// Read-only estimate using the exact server-owned period pricing and verified
// usage used by closedMonthInvoice. Not an invoice or actual supplier cost.
function createPeriodOverview(query,now=Date.now){
 return async function periodOverview(req,res){
  res.set("Cache-Control","private, no-store");
  const tenant=req.tenant_id;
  if(!Number.isSafeInteger(tenant)||tenant<1)return res.status(401).json({ok:false,error:"unauthorized"});
  const q=req.query||{};
  if(Object.keys(q).length!==1||typeof q.period!=="string"||!/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(q.period))return res.status(400).json({ok:false,error:"invalid_period"});
  const start=q.period+"-01",end=new Date(Date.UTC(Number(q.period.slice(0,4)),Number(q.period.slice(5)),1)).toISOString().slice(0,10);
  if(Date.parse(start)>now())return res.status(400).json({ok:false,error:"future_period"});
  try{
   const {rows}=await query(`WITH usage AS (
     SELECT COALESCE(SUM(quantity) FILTER(WHERE unit='voice_seconds'),0) AS seconds,
       COALESCE(SUM(quantity) FILTER(WHERE unit='ai_tokens'),0) AS tokens
     FROM public.analytics_events WHERE tenant_id=$1 AND event_type='ACA_VERIFIED_USAGE'
       AND created_at >= $2::timestamp AND created_at < $3::timestamp
   ), price AS (
     SELECT minute_rate_cents,token_rate_micros FROM public.aca_period_pricing
       WHERE tenant_id=$1 AND period_start=$2::timestamp
   )
   SELECT usage.seconds::text AS voice_seconds,usage.tokens::text AS ai_tokens,
     price.minute_rate_cents::text,price.token_rate_micros::text,
     ROUND(usage.seconds*price.minute_rate_cents::numeric/6000 + usage.tokens*price.token_rate_micros::numeric/1000000,2)::text AS estimated_usd
   FROM usage LEFT JOIN price ON true`,[tenant,start,end]);
   if(rows.length!==1)throw Error("invalid_result");
   const r=rows[0];
   return res.json({ok:true,period:q.period,closed:Date.parse(end)<=now(),currency:"USD",
     voiceSeconds:r.voice_seconds,aiTokens:r.ai_tokens,minuteRateCents:r.minute_rate_cents,
     tokenRateMicros:r.token_rate_micros,estimatedAmount:r.estimated_usd,
     status:r.estimated_usd===null?"pricing_unavailable":"metered_usage_estimate",
     invoiceIssued:false});
  }catch{return res.status(503).json({ok:false,error:"period_overview_unavailable"});}
 };
}
module.exports={createPeriodOverview};
