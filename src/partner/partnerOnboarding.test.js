"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { generateKeyPairSync, sign, createHash } = require("node:crypto");
const { createInactiveOnboarding, grantBytes } = require("./partnerOnboarding");
function fixture() {
 const {publicKey,privateKey} = generateKeyPairSync("ed25519");
 const bytes = Buffer.from("synthetic agreement, not adopted");
 const digest = createHash("sha256").update(bytes).digest("hex");
 const grant = {id:"a".repeat(32),tenantId:7,subject:"fixture@example.test",kind:"reseller",agreementVersion:"1.0",agreementDigest:digest,expiresAt:2000};
 const signature = sign(null,grantBytes(grant),privateKey).toString("hex");
 const acceptance = {accepted:true,version:"1.0",digest};
 const state = {queries:[],identity:true,approval:true,clock:true,duplicate:false,released:false};
 const claims = {purpose:"verified_business",sub:grant.subject,tenant_id:7,exp:2000};
 const client = {async query(sql,args){state.queries.push([sql,args]); if(sql.startsWith("SELECT email"))return {rows:state.identity?[{}]:[]}; if(sql.startsWith("SELECT grant_id"))return {rows:state.approval?[{}]:[]}; if(sql.startsWith("UPDATE"))return {rows:state.clock?[{}]:[]}; if(sql.startsWith("INSERT")){if(state.duplicate)throw Error("duplicate");return {rows:[{registration_id:"1",status:"inactive"}]};}return {rows:[]};},release(){state.released=true;}};
 const register = createInactiveOnboarding({pool:{connect:async()=>client},verifyBusinessToken:async()=>claims,ownerPublicKey:publicKey.export({type:"spki",format:"pem"}),adoptedAgreement:{bytes,digest,version:"1.0"}});
 return {register, input:{businessToken:"synthetic",grant,signature,acceptance}, state,claims};
}
test("signed owner approval plus explicit digest acceptance creates inactive record atomically",async()=>{const f=fixture();assert.deepEqual(await f.register(f.input),{registrationId:"1",status:"inactive"});assert.equal(f.state.queries.at(-1)[0],"COMMIT");assert.equal(f.state.released,true);assert.deepEqual(f.state.queries.find(x=>x[0].startsWith("INSERT"))[1].slice(0,3),[7,"fixture@example.test","reseller"]);});
for(const [name,change] of [["foreign tenant",f=>f.claims.tenant_id=8],["foreign identity",f=>f.claims.sub="other@example.test"],["tampered grant",f=>f.input.grant.kind="referral"],["invalid signature",f=>f.input.signature="0".repeat(128)],["wrong agreement",f=>f.input.acceptance.digest="0".repeat(64)],["no explicit consent",f=>f.input.acceptance.accepted=false]])test(name+" denied before DB",async()=>{const f=fixture();change(f);await assert.rejects(f.register(f.input),{code:"PARTNER_ONBOARDING_DENIED"});assert.equal(f.state.queries.length,0);});
for(const [name,change] of [["inactive identity",f=>f.state.identity=false],["revoked or consumed approval",f=>f.state.approval=false],["expired authority",f=>f.state.clock=false],["duplicate registration",f=>f.state.duplicate=true]])test(name+" rolls back",async()=>{const f=fixture();change(f);await assert.rejects(f.register(f.input),{code:"PARTNER_ONBOARDING_DENIED"});assert.equal(f.state.queries.at(-1)[0],"ROLLBACK");assert.equal(f.state.released,true);assert.ok(!f.state.queries.some(x=>x[0]==="COMMIT"));});
