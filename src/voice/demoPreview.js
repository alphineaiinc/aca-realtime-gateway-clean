"use strict";
const {createHash}=require("node:crypto");
const {informationLine,remainingMs}=require("./realtimeLine");
const {profileFor,spokenName}=require("./businessReception");

function eligible(route) {
  return route.workflowVersion===2 && route.schema.realtime_line?.demo==="industry_preview_v1" &&
    informationLine(route);
}

// Only the current demo call can consume a slot. The UPDATE serializes
// attempts, including a replay racing the first correct submission.
const redeem=`
UPDATE public.aca_demo_previews s
SET attempts_left=s.attempts_left-1,
    used_at=CASE WHEN s.digest=$1 THEN clock_timestamp() END
FROM public.aca_realtime_admission a
JOIN public.tenant_phone_numbers p USING (phone_number,tenant_id)
JOIN public.tenant_workflow_configs c USING (tenant_id)
JOIN public.voice_workflow_definitions d ON d.workflow_id=c.workflow_id AND d.version=c.workflow_version
WHERE a.tenant_id=$2 AND a.phone_number=$3 AND a.active_call=$4
  AND a.enabled AND a.active_until>clock_timestamp() AND p.is_active AND c.is_active AND d.is_active
  AND c.workflow_id='request_only' AND c.workflow_version=2
  AND d.schema_json->'realtime_line'->>'demo'='industry_preview_v1'
  AND s.phone_number=a.phone_number AND s.tenant_id=a.tenant_id
  AND s.issued_at<=clock_timestamp() AND s.expires_at>clock_timestamp()
  AND s.used_at IS NULL AND s.attempts_left>0
RETURNING CASE WHEN s.used_at IS NOT NULL THEN s.display_name END AS business,
          CASE WHEN s.used_at IS NOT NULL THEN s.public_profile END AS profile`;

async function claimPreview(route,digits,query=(...args)=>require("../db/inboundVoice").inboundPool().query(...args)) {
  if (!eligible(route) || !/^[0-9]{8}$/.test(digits)) return null;
  remainingMs(route);
  const digest=createHash("sha256").update(digits).digest("hex");
  const {rows}=await query(redeem,[digest,route.tenantId,route.calledNumber,route.callSid]);
  remainingMs(route);
  const row=rows[0];
  if (rows.length!==1 || typeof row.business!=="string" || !spokenName.test(row.business)) return null;
  const profile=profileFor(row.profile);
  if (!profile.industry || !profile.services) return null;
  // A prompt snapshot only. Never mint a routing context or change the lease.
  return {requestBusiness:row.business,languageCode:route.languageCode,reception:{profile}};
}
module.exports={eligible,claimPreview};
