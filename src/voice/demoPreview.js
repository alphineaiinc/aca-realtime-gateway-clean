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
// Only the presence of a usable test slot affects the menu. No profile,
// digits, or caller data is loaded by this check. Recheck on the stream
// worker rather than trusting a hint from the phone.
const menuRoutes=new WeakSet();
async function offerPreview(query,route) {
  if (!eligible(route)) return false;
  try {
    const result=await query(`SELECT 1 FROM public.aca_demo_previews
      WHERE tenant_id=$1 AND phone_number=$2 AND used_at IS NULL
      AND attempts_left>0 AND issued_at<=now() AND expires_at>now()`,
      [route.tenantId,route.calledNumber]);
    if (result.rows.length!==1) return false;
    menuRoutes.add(route);
    return true;
  } catch { return false; } // An unavailable preview must not take down the demo.
}
function hasMenu(route) { return menuRoutes.has(route); }
const MENU_NOTICE="Alphine AI. I’m an AI assistant. OpenAI will process your voice. For the demo, press one to agree after the beep. If you have a test code, press two instead. Wait for the second beep, enter your eight digits, then press one to agree.";

// Short, single-frequency G.711 mu-law cues for the existing phone stream.
// These are audio, not DTMF. No provider connection is needed before consent.
function cue(hz) {
  const bytes=Buffer.alloc(1280);
  for(let i=0;i<bytes.length;i++) {
    const envelope=Math.min(1,i/80,(bytes.length-1-i)/80);
    const sample=Math.round(5200*envelope*Math.sin(2*Math.PI*hz*i/8000));
    const magnitude=Math.abs(sample)+132;
    const exponent=Math.floor(Math.log2(magnitude))-7;
    const mantissa=(magnitude>>(exponent+3))&15;
    bytes[i]=~((sample<0?128:0)|(exponent<<4)|mantissa)&255;
  }
  return bytes.toString("base64");
}
const readyCue=cue(500), entryCue=cue(900);
module.exports={eligible,claimPreview,offerPreview,hasMenu,MENU_NOTICE,readyCue,entryCue};
