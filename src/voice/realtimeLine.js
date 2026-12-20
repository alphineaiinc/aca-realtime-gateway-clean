"use strict";
const {isValidatedRoutingContext}=require("./tenantResolver");
const {VERSION,sharedSchema}=require("./businessReception");
const {voiceDefaults}=require("./voiceDefaults");

// A public information line must never use the test prompt or an unrelated
// business's knowledge. Its limits and lease live in the inbound database.
const INFO_NOTICE="Alphine AI. I’m an AI assistant. OpenAI will process your voice. After this message, press one to agree.";
const availableVoices=new Set(["alloy","ash","ballad","coral","echo","sage","shimmer","verse","marin","cedar"]);
function voiceFor(route) {
  const voice=route.realtimeVoice || voiceDefaults.voice;
  if (!availableVoices.has(voice)) throw Error("INVALID_REALTIME_VOICE");
  return voice;
}
function informationLine(route) {
  const line=route?.schema?.realtime_line;
  if (route?.clusterId==="request_only" && route.workflowVersion===VERSION) {
    if (!isValidatedRoutingContext(route) || !sharedSchema(route.schema) ||
        !route.requestBusiness || !route.reception) throw Error("UNVERIFIED_INFORMATION_LINE");
    voiceFor(route);
    return true;
  }
  const reserved=route?.clusterId==="request_only" && route.workflowVersion===2;
  if (!reserved && line===undefined) return false;
  if (!isValidatedRoutingContext(route) || !reserved || !line || route.schema.realtime_pilot!==undefined ||
      line.kind!=="alphine_public_info" || ![undefined,"industry_preview_v1"].includes(line.demo) ||
      ![undefined,"Bella"].includes(line.assistant_name) || line.tenant_id!==route.tenantId || line.number!==route.calledNumber ||
      route.requestBusiness!=="Alphine AI" || route.region!=="CA" || route.languageCode!=="en-CA") {
    throw Error("UNVERIFIED_INFORMATION_LINE");
  }
  voiceFor(route);
  return true;
}

// A single UPDATE serializes workers. Repeated deliveries of the same
// pending CallSid reuse its grant and do not renew the lease or spend quota.
function reservationSQL(additional) {
  return `
WITH reservation AS (
 UPDATE public.aca_realtime_admission a SET
   admitted=CASE WHEN active_call=$2 THEN admitted
                 WHEN usage_month IS DISTINCT FROM date_trunc('month',statement_timestamp() AT TIME ZONE 'America/Toronto')::date THEN 1
                 ELSE admitted+1 END,
   usage_month=CASE WHEN active_call=$2 THEN usage_month
                    ELSE date_trunc('month',statement_timestamp() AT TIME ZONE 'America/Toronto')::date END,
   active_call=$2,
   active_until=CASE WHEN active_call=$2 THEN active_until ELSE statement_timestamp()+interval '180 seconds' END
 WHERE enabled AND a.tenant_id=$4 AND a.phone_number=${additional ? "$7" : "$5"} AND (
   (active_call=$2 AND active_until>statement_timestamp()) OR
   ((active_call IS NULL OR active_until<=statement_timestamp()) AND
    (usage_month IS DISTINCT FROM date_trunc('month',statement_timestamp() AT TIME ZONE 'America/Toronto')::date OR admitted<monthly_limit)
    AND NOT EXISTS(SELECT 1 FROM public.voice_stream_grants WHERE call_sid=$2)))
 RETURNING tenant_id,phone_number
)
INSERT INTO public.voice_stream_grants AS existing
 (token_hash,call_sid,account_sid,tenant_id,called_number,expires_at,token_ciphertext)
 SELECT $1,$2,$3,tenant_id,$5::text,statement_timestamp()+interval '60 seconds',$6 FROM reservation
 ON CONFLICT (call_sid) DO UPDATE SET call_sid=existing.call_sid
 WHERE existing.account_sid=EXCLUDED.account_sid AND existing.tenant_id=EXCLUDED.tenant_id
 AND existing.called_number=EXCLUDED.called_number AND existing.consumed_at IS NULL
 AND existing.expires_at>statement_timestamp()
 RETURNING token_hash,token_ciphertext`;

}
const reserveSQL=reservationSQL(false);
const additionalReserveSQL=reservationSQL(true);

const deadlines=new WeakMap();
async function confirmLease(query,route) {
  if (!informationLine(route)) return true;
  const started=Date.now();
  const result=await query(`SELECT floor(1000*extract(epoch FROM active_until-clock_timestamp()))::integer AS left_ms
    FROM public.aca_realtime_admission WHERE tenant_id=$1 AND phone_number=$2 AND active_call=$3 AND enabled`,
    [route.tenantId,route.admissionNumber,route.callSid]);
  const remaining=result.rows[0]?.left_ms;
  if (!Number.isInteger(remaining) || remaining<15000 || remaining>180000) return false;
  // Leave headroom for the carrier to process the hangup.
  deadlines.set(route,started+remaining-4000);
  return true;
}
function remainingMs(route) {
  const left=deadlines.get(route)-Date.now();
  if (!Number.isFinite(left) || left<11000) throw Error("NO_ACTIVE_LINE_LEASE");
  return left;
}
async function releaseLine(query,route) {
  if (!deadlines.has(route)) return;
  deadlines.delete(route);
  await query(`UPDATE public.aca_realtime_admission SET active_call=NULL,active_until=NULL
    WHERE tenant_id=$1 AND phone_number=$2 AND active_call=$3`,[route.tenantId,route.admissionNumber,route.callSid]);
}
module.exports={INFO_NOTICE,informationLine,voiceFor,reserveSQL,additionalReserveSQL,confirmLease,remainingMs,releaseLine};
