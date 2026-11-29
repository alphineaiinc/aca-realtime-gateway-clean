"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {Pool}=require("pg");
const {createCarrierAdmissionStore}=require("../src/voice/carrierAdmissionStore");
const {createSipGatewayAdapter,claimSipMediaAdmission}=require("../src/voice/sipGatewayAdapter");
const {carrierCallIdentity}=require("../src/voice/carrierCallIdentity");
const {readNoticePolicy}=require("../src/voice/voiceNoticePolicy");
test("notice-bound SIP grants through actual isolated PostgreSQL store",async(t)=>{
 const pool=new Pool({connectionString:"postgres://notice_fixture:notice_fixture_only@127.0.0.1:5432/notice_fixture",connectionTimeoutMillis:5000});
 try{
 await pool.query("CREATE TABLE public.master_tenants(id integer PRIMARY KEY); INSERT INTO public.master_tenants VALUES (1),(2)");
 await pool.query(fs.readFileSync("migrations/019_carrier_admission.sql","utf8"));
 const store=createCarrierAdmissionStore(pool);
 const base={carrier:"sip",accountId:"fixture",calledNumber:"+14165550101"};
 await pool.query("INSERT INTO public.aca_carrier_bindings VALUES ($1,$2,$3,1,true)",[base.carrier,base.accountId,base.calledNumber]);
 const env={ACA_VOICE_NOTICE_VERSION:"fixture-v1",ACA_VOICE_NOTICE_TEXT_BY_LANGUAGE:JSON.stringify({"en-GB":"Synthetic fixture only","fr-CA":"Synthetic alternative"})};
 let proof;
 const gateway=createSipGatewayAdapter({env,store,lookupBinding:store.lookupBinding,
 verifySignaling:async x=>x.kind==="signal"?x.identity:null,verifyMedia:async x=>x.kind==="media"?x.identity:null,
 verifyNoticeCompletion:async()=>proof});
 function scenario(id){
 const identity={...base,callId:id};
 proof={completed:true,callKey:carrierCallIdentity(identity),policyDigest:readNoticePolicy(env).digest,tenantId:1,language:"en-GB",completedAt:Date.now()};
 return {signal:{kind:"signal",identity},media:{kind:"media",identity},key:proof.callKey};
 }
 async function row(key){return (await pool.query("SELECT token_hash,consumed_at,expires_at FROM public.aca_carrier_grants WHERE call_key=$1",[key])).rows[0];}
 await t.test("no proof or wrong tenant cannot reserve a row",async()=>{
 const x=scenario("missing");proof=null;assert.equal(await gateway.issue(x.signal),null);assert.equal(await row(x.key),undefined);
 const y=scenario("wrong-tenant");proof.tenantId=2;assert.equal(await gateway.issue(y.signal),null);assert.equal(await row(y.key),undefined);
 });
 await t.test("changed notice cannot consume durable grant, correct evidence can claim once",async()=>{
 const x=scenario("drift"),original={...proof};
 const token=await gateway.issue(x.signal);assert.ok(token);
 assert.notEqual((await row(x.key)).token_hash,require("node:crypto").createHash("sha256").update(token).digest("hex"));
 proof={...original,language:"fr-CA"};assert.equal(await gateway.consume(x.media,token),null);assert.equal((await row(x.key)).consumed_at,null);
 env.ACA_VOICE_NOTICE_VERSION="fixture-v2";proof={...original,policyDigest:readNoticePolicy(env).digest};assert.equal(await gateway.consume(x.media,token),null);
 env.ACA_VOICE_NOTICE_VERSION="fixture-v1";proof=original;
 const results=await Promise.all([gateway.consume(x.media,token),gateway.consume(x.media,token)]);
 assert.equal(results.filter(Boolean).length,1);assert.ok((await row(x.key)).consumed_at);
 const admitted=results.find(Boolean);assert.equal(await claimSipMediaAdmission({...admitted}),false);assert.equal(await claimSipMediaAdmission(admitted),true);assert.equal(await claimSipMediaAdmission(admitted),false);
 });
 await t.test("revocation and reactivation permanently invalidate outstanding grant",async()=>{
 const x=scenario("revoked");const token=await gateway.issue(x.signal);assert.ok(token);
 await pool.query("UPDATE public.aca_carrier_bindings SET active=false");await pool.query("UPDATE public.aca_carrier_bindings SET active=true");
 assert.equal(await gateway.consume(x.media,token),null);assert.equal((await row(x.key)).consumed_at,null);
 });
 await t.test("tenant reassignment and grant expiry deny admission",async()=>{
 const x=scenario("reassigned");const token=await gateway.issue(x.signal);assert.ok(token);
 await pool.query("UPDATE public.aca_carrier_bindings SET tenant_id=2");await pool.query("UPDATE public.aca_carrier_bindings SET tenant_id=1");
 assert.equal(await gateway.consume(x.media,token),null);
 const y=scenario("expired");const other=await gateway.issue(y.signal);assert.ok(other);
 await pool.query("UPDATE public.aca_carrier_grants SET expires_at=clock_timestamp()-interval '1 second' WHERE call_key=$1",[y.key]);
 assert.equal(await gateway.consume(y.media,other),null);
 });
 }finally{await pool.end();}
});
