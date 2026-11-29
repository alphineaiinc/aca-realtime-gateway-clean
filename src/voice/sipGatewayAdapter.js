"use strict";
const {createHash}=require("node:crypto");
const {carrierCallIdentity}=require("./carrierCallIdentity");
const {createCarrierMediaAdmission}=require("./carrierMediaAdmission");
const {readNoticePolicy}=require("./voiceNoticePolicy");
// Internal permits are single-use and cannot be supplied by a transport client.
const permits=new WeakMap();
function claimSipMediaAdmission(admitted){
 const check=admitted&&permits.get(admitted);
 if(!check)return false;
 permits.delete(admitted);
 return check();
}
// verifyNoticeCompletion MUST be a trusted, server-side gateway evidence lookup;
// it must not infer playback from request flags, SIP signaling or token possession.
function createSipGatewayAdapter({verifySignaling,verifyMedia,verifyNoticeCompletion,lookupBinding,store,env=process.env,entitlementGate=require("../brain/subscriptionEntitlement").inactiveGate,enforceEntitlement=false}){
 if(typeof verifySignaling!=="function"||typeof verifyMedia!=="function")throw Error("INVALID_SIP_VERIFIER");
 // Only the server-owned binding supplies the tenant to the entitlement gate.
 const entitledBinding=async input=>{
  try{
   const binding=await lookupBinding(input);
   if(binding?.active!==true||!Number.isSafeInteger(binding.tenantId)||binding.tenantId<=0)return null;
   if(enforceEntitlement===false)return binding;
   if(enforceEntitlement!==true||typeof entitlementGate!=="function")return null;
   const tenantId=binding.tenantId;
   if((await entitlementGate(tenantId))?.allowed!==true)return null;
   const fresh=await lookupBinding(input);
   if(fresh?.active!==true||fresh.tenantId!==tenantId)return null;
   return fresh;
  }catch{return null;}
 };
 const make=verify=>createCarrierMediaAdmission({authenticate:async input=>{
  try{
   const policy=readNoticePolicy(env);
   if(!policy||typeof verifyNoticeCompletion!=="function")return null;
   const identity=await verify(input);
   if(identity?.carrier!=="sip")return null;
   const canonical=Object.freeze({carrier:identity.carrier,accountId:identity.accountId,callId:identity.callId,calledNumber:identity.calledNumber});
   const key=carrierCallIdentity(canonical);
   const proof=await verifyNoticeCompletion(canonical);
   const now=Date.now();
   if(!proof||proof.completed!==true||proof.callKey!==key||proof.policyDigest!==policy.digest||
     !Number.isSafeInteger(proof.tenantId)||proof.tenantId<=0||!policy.textFor(proof.language)||
     !Number.isSafeInteger(proof.completedAt)||proof.completedAt>now||now-proof.completedAt>120000||
     readNoticePolicy(env)?.digest!==policy.digest)return null;
   const noticeBinding=createHash("sha256").update(JSON.stringify([key,proof.tenantId,proof.language,proof.policyDigest,proof.completedAt])).digest("hex");
   return {...canonical,noticeBinding,noticeTenantId:proof.tenantId};
  }catch{return null;}
 },lookupBinding:entitledBinding,store});
 const signaling=make(verifySignaling),media=make(verifyMedia);
 return Object.freeze({issue:input=>signaling.issue(input),async consume(input,token){
  const policy=readNoticePolicy(env);
  if(!policy)return null;
  const admitted=await media.consume(input,token);
  if(!admitted||readNoticePolicy(env)?.digest!==policy.digest)return null;
  const expires=Date.now()+60000;
  permits.set(admitted,()=>Date.now()<=expires&&readNoticePolicy(env)?.digest===policy.digest);
  return admitted;
 }});
}
module.exports={createSipGatewayAdapter,claimSipMediaAdmission};
