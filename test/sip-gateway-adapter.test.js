"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {createSipGatewayAdapter,claimSipMediaAdmission}=require("../src/voice/sipGatewayAdapter");
const {readNoticePolicy}=require("../src/voice/voiceNoticePolicy");
const {carrierCallIdentity}=require("../src/voice/carrierCallIdentity");
function fixture(){
 const identity={carrier:"sip",accountId:"fixture",callId:"call",calledNumber:"+2348000000000"};
 const env={ACA_VOICE_NOTICE_VERSION:"fixture-v1",ACA_VOICE_NOTICE_TEXT_BY_LANGUAGE:JSON.stringify({"en-GB":"Synthetic fixture only","fr-CA":"Synthetic alternate fixture"})};
 let grant,active=true,proof={completed:true,callKey:carrierCallIdentity(identity),policyDigest:readNoticePolicy(env).digest,tenantId:1,language:"en-GB",completedAt:Date.now()};
 const gateway=createSipGatewayAdapter({env,
 verifySignaling:async x=>x==="signal"?identity:null,verifyMedia:async x=>x==="media"?identity:null,
 verifyNoticeCompletion:async()=>proof,lookupBinding:async()=>({active,tenantId:1}),
 store:{reserve:async x=>{if(grant)return false;grant=x;return true;},consume:async x=>{if(!grant||grant.used||grant.tokenHash!==x.tokenHash||grant.key!==x.key||grant.tenantId!==x.tenantId)return false;grant.used=true;return true;}}});
 return {gateway,env,identity,get proof(){return proof},set proof(x){proof=x},set active(x){active=x}};
}
test("SIP signaling proof cannot substitute for media proof",async()=>{
 const {gateway}=fixture();assert.equal(await gateway.issue("media"),null);
 const token=await gateway.issue("signal");assert.ok(token);
 assert.equal(await gateway.consume("signal",token),null);
 const admitted=await gateway.consume("media",token);assert.equal(admitted.tenantId,1);
 assert.equal(await claimSipMediaAdmission({...admitted}),false);
 assert.equal(await claimSipMediaAdmission(admitted),true);assert.equal(await claimSipMediaAdmission(admitted),false);
 assert.equal(await gateway.consume("media",token),null);
});
test("SIP notice absent, incomplete, stale, wrong call, tenant or language denies issuance",async()=>{
 for(const change of [null,{completed:false},{completedAt:0},{callKey:"wrong"},{tenantId:2},{language:"de-DE"},{policyDigest:"wrong"}]){
  const f=fixture();f.proof=change===null?null:{...f.proof,...change};assert.equal(await f.gateway.issue("signal"),null);
 }
 const f=fixture();delete f.env.ACA_VOICE_NOTICE_VERSION;assert.equal(await f.gateway.issue("signal"),null);
});
test("SIP changed completion evidence or policy cannot consume original grant",async()=>{
 const f=fixture();const token=await f.gateway.issue("signal");assert.ok(token);
 f.proof={...f.proof,language:"fr-CA"};assert.equal(await f.gateway.consume("media",token),null);
 f.env.ACA_VOICE_NOTICE_VERSION="fixture-v2";f.proof={...f.proof,policyDigest:readNoticePolicy(f.env).digest};assert.equal(await f.gateway.consume("media",token),null);
});
test("SIP permit revoked by policy drift before transport attachment",async()=>{
 const f=fixture();const token=await f.gateway.issue("signal");const admitted=await f.gateway.consume("media",token);assert.ok(admitted);
 delete f.env.ACA_VOICE_NOTICE_VERSION;assert.equal(await claimSipMediaAdmission(admitted),false);
});
