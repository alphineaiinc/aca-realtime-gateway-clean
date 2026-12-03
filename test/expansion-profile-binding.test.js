"use strict";
const test=require("node:test");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {compileFunction}=require("node:vm");
async function cases(source,check,load){
 const month="2026-11";
 const profile={region:"NG",preferred_lang:"en-NG"};
 const valid={status:"verified",verificationStale:false,requirements:{region:"NG",language:"en-NG"}};
 async function run(pilot){
  const mod={exports:{}};
  const deps={"./billableUsage":{summarizeUsage:async()=>({voice_seconds:"0",ai_tokens:"0"})},"../voice/voiceLocale":{classifyVoiceLocale:()=>({evaluationOnly:true})},"../security/pilotReadiness":{status:async()=>pilot},"./terminalOutcomes":{measureTerminalOutcomes:async()=>null}};
  load(source,n=>{if(!Object.hasOwn(deps,n))throw Error(n);return deps[n]},mod);
  return mod.exports.measureExpansionReadiness({query:async()=>({rows:[profile]})},{tenantId:7,country:"NG",month});
 }
 for(const [name,pilot] of [["country changes between reads",{...valid,requirements:{region:"GH",language:"en-NG"}}],["language changes between reads",{...valid,requirements:{region:"NG",language:"en-GH"}}],["verification freshness absent",{...valid,verificationStale:undefined}],["verification requirements absent",{...valid,requirements:undefined}]]) {
  await check(name,async()=>{const r=await run(pilot);if(r.evidence.workflowBehavior!=="unknown"||r.pilotConfiguration!=="unknown"||r.operationalAcceptance!=="hold")throw Error(JSON.stringify({workflow:r.evidence.workflowBehavior,configuration:r.pilotConfiguration}));});
 }
 await check("matching verified profile retains configuration evidence",async()=>{const r=await run(valid);if(r.evidence.workflowBehavior!=="configuration_verified"||r.pilotConfiguration!=="verified"||r.dispatchAuthority!=="not_authorized"||r.operationalAcceptance!=="hold")throw Error("matching evidence lost");});
 await check("revoked configuration remains revoked without readiness",async()=>{const r=await run({...valid,status:"revoked"});if(r.pilotConfiguration!=="revoked"||r.evidence.workflowBehavior!=="unknown")throw Error("revocation lost");});
}
test("ACA089 profile binding",async t=>{await cases(readFileSync(join(__dirname,"../src/analytics/commercialReadiness.js"),"utf8"),(name,fn)=>t.test(name,fn),(s,r,m)=>compileFunction(s,["require","module"])(r,m));});
