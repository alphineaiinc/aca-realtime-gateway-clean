"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {Pool}=require("pg");
const port=Number(process.env.ACA_PRODUCT_TEST_PORT||5432);
if(!Number.isInteger(port)||port<1||port>65535)throw Error("Invalid local fixture port");
const fixtureUrl=name=>"postgres://onboarding_test:onboarding_test_only@127.0.0.1:"+port+"/"+name;

function admissionTransaction(pool){
 return {transact:async work=>{
  const client=await pool.connect();
  try{
   await client.query("BEGIN");
   const value=await work(client.query.bind(client));
   await client.query("COMMIT");
   return value;
  }catch(error){
   await client.query("ROLLBACK");
   throw error;
  }finally{client.release();}
 }};
}
test("isolated product migration chain and verified onboarding",async()=>{
 const bootstrap=new Pool({connectionString:fixtureUrl("onboarding_test")});
 try{await bootstrap.query("CREATE DATABASE aca_product_staging");}finally{await bootstrap.end();}
 const pool=new Pool({connectionString:fixtureUrl("aca_product_staging")});
 try{
 await pool.query("CREATE TABLE public.master_tenants(id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,business_name TEXT,preferred_lang TEXT,region TEXT); CREATE TABLE public.billing_invoices(id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tenant_id INTEGER,amount_usd NUMERIC,status TEXT); CREATE TABLE public.analytics_events(id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tenant_id INTEGER,event_type TEXT,quantity NUMERIC,unit TEXT,meta JSONB,created_at TIMESTAMP DEFAULT NOW());");
 for(const name of fs.readdirSync("migrations").filter(n=>/^0(0[7-9]|1[0-8])_.*\.sql$/.test(n)).sort())await pool.query(fs.readFileSync("migrations/"+name,"utf8"));
 await pool.query(fs.readFileSync("migrations/draft_onboarding_challenges.sql","utf8"));
 const {issueChallenge}=require("../src/security/onboardingChallenge");
 const {provisionVerifiedBusiness}=require("../src/security/provisionVerifiedBusiness");
 const {prepareRouting}=require("../src/security/prepareRouting");
 const email="product-fixture@example.test",businessName="Disposable business";
 const {token,challenge}=issueChallenge({email,businessName});
 await pool.query("INSERT INTO public.onboarding_challenges(token_hash,purpose,email,business_name,expires_at) VALUES($1,$2,$3,$4,$5)",[challenge.tokenHash,challenge.purpose,email,businessName,new Date(challenge.expiresAt)]);
 const result=await provisionVerifiedBusiness({pool,token,email,businessName});assert.equal(result.ok,true);
 const tenantId=result.result.tenantId;
 assert.equal((await provisionVerifiedBusiness({pool,token,email,businessName})).ok,false);
 await prepareRouting(pool,{tenantId,workflowId:"generic",phoneNumber:"+14165550123"});
 const {rows}=await pool.query("SELECT i.is_active AS identity_active,r.is_active AS notification_active,n.is_active AS number_active,c.is_active AS workflow_active FROM aca_business_identities i JOIN aca_notification_recipients r USING(tenant_id) JOIN tenant_phone_numbers n USING(tenant_id) JOIN tenant_workflow_configs c USING(tenant_id) WHERE i.tenant_id=$1",[tenantId]);
 assert.deepEqual(rows,[{identity_active:true,notification_active:false,number_active:false,workflow_active:false}]);
 await pool.query(fs.readFileSync("migrations/019_carrier_admission.sql","utf8"));
 const store=require("../src/voice/carrierAdmissionStore").createCarrierAdmissionStore(pool);
 const admission=require("../src/voice/carrierMediaAdmission").createCarrierMediaAdmission({authenticate:async x=>x,lookupBinding:store.lookupBinding,store});
 const carrierCall={carrier:"sip",accountId:"fixture",callId:"fixture-1",calledNumber:"+2348000000000"};
 await pool.query("INSERT INTO aca_carrier_bindings(carrier,account_id,called_number,tenant_id,active) VALUES($1,$2,$3,$4,true)",[carrierCall.carrier,carrierCall.accountId,carrierCall.calledNumber,tenantId]);
 assert.equal(await admission.issue({...carrierCall,accountId:"wrong"}),null);
 const tokens=(await Promise.all([admission.issue(carrierCall),admission.issue(carrierCall)])).filter(Boolean);
 assert.equal(tokens.length,1);
 assert.equal(await admission.consume({...carrierCall,calledNumber:"+2348000001"},tokens[0]),null);
 assert.equal((await Promise.all([admission.consume(carrierCall,tokens[0]),admission.consume(carrierCall,tokens[0])])).filter(Boolean).length,1);
 const expired={...carrierCall,callId:"fixture-2"},expiredToken=await admission.issue(expired);
 await pool.query("UPDATE aca_carrier_grants SET expires_at=clock_timestamp()-interval '1 second' WHERE consumed_at IS NULL");
 assert.equal(await admission.consume(expired,expiredToken),null);
 const revoked={...carrierCall,callId:"fixture-3"},revokedToken=await admission.issue(revoked);
 await pool.query("UPDATE aca_carrier_bindings SET active=false");
 assert.equal(await admission.consume(revoked,revokedToken),null);
 await pool.query("UPDATE aca_carrier_bindings SET active=true");
 assert.equal(await admission.consume(revoked,revokedToken),null);
 console.log("Carrier durable admission concurrency, expiry and revocation passed");
 const {deliverOne}=require("../src/voice/requestNotificationWorker");
 const {createTenantResolver}=require("../src/voice/tenantResolver");
 const {saveConfirmedRequest}=require("../src/voice/confirmedRequestStore");
 const query=pool.query.bind(pool),resolve=createTenantResolver({query});
 const callSid="CA"+"a".repeat(32);
 assert.equal((await resolve({calledNumber:"+14165550123",callSid})).reason,"INACTIVE_NUMBER");
 await pool.query("UPDATE voice_workflow_definitions SET is_active=TRUE WHERE workflow_id='generic'; UPDATE tenant_workflow_configs SET is_active=TRUE; UPDATE tenant_phone_numbers SET is_active=TRUE");
 const context=await resolve({calledNumber:"+14165550123",callSid});
 assert.equal(context.ok,true);
 const intent=context.schema.intents[0];
 const requestAdmission=admissionTransaction(pool);
 const slots=Object.fromEntries(intent.required_slots.map(k=>[k,k==="name"?"Disposable caller":"Fixture value"]));
 slots.tenant_id=999;
 const id=await saveConfirmedRequest(context,intent.intent,slots,requestAdmission);
 assert.equal(await saveConfirmedRequest(context,intent.intent,slots,requestAdmission),id);
 await assert.rejects(saveConfirmedRequest(context,intent.intent,{...slots,[intent.required_slots[0]]:"Changed fixture"},requestAdmission),/REQUEST_CONFLICT/);
 await assert.rejects(saveConfirmedRequest({...context},intent.intent,slots,requestAdmission),/INVALID_REQUEST_CONTEXT/);
 const stored=await pool.query("SELECT details FROM aca_customer_requests WHERE id=$1 AND tenant_id=$2",[id,tenantId]);
 assert.equal(stored.rows.length,1);assert.equal(stored.rows[0].details.tenant_id,undefined);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM aca_request_outbox WHERE request_id=$1",[id])).rows[0].n,1);
 let sent=0;
 const sendMail=async mail=>{sent++;assert.equal(mail.to,email);assert.ok(!mail.text.includes("Disposable caller"));return {accepted:[email]};};
 assert.equal(await deliverOne({pool,sendMail}),false);assert.equal(sent,0);
 await pool.query("UPDATE aca_notification_recipients SET is_active=TRUE WHERE tenant_id=$1",[tenantId]);
 // A distinct disposable request exercises ambiguous delivery without clearing its tombstone.
 const uncertainContext=await resolve({calledNumber:"+14165550123",callSid:"CA"+"b".repeat(32)});
 const uncertainId=await saveConfirmedRequest(uncertainContext,intent.intent,slots,requestAdmission);
 // Temporarily exclude the success fixture from the queue.
 await pool.query("UPDATE aca_request_outbox SET delivered_at=now() WHERE request_id=$1",[id]);
 Object.assign(process.env,{ACA_STAGING_EMAIL_ONLY:"true",ACA_STAGING_EMAIL_TENANT_ID:String(tenantId),ACA_STAGING_EMAIL_REQUEST_ID:String(uncertainId),ACA_STAGING_EMAIL_RECIPIENT:email});
 await assert.rejects(deliverOne({pool,sendMail:async()=>({accepted:[]})}),/REQUEST_NOTIFICATION_UNCERTAIN/);
 assert.equal((await pool.query("SELECT state FROM aca_request_email_reservations WHERE request_id=$1",[uncertainId])).rows[0].state,"uncertain");
 assert.equal((await pool.query("SELECT delivered_at FROM aca_request_outbox WHERE request_id=$1",[uncertainId])).rows[0].delivered_at,null);
 assert.equal(await deliverOne({pool,sendMail:async()=>{throw Error("duplicate");}}),false);
 await pool.query("UPDATE aca_request_outbox SET delivered_at=NULL WHERE request_id=$1",[id]);
 // Reset only the singleton marker in this disposable local database to exercise a second independent scenario; preserve the uncertain tombstone.
 await pool.query("UPDATE public.aca_request_email_reservations SET staging_attempt=NULL WHERE request_id=$1",[uncertainId]);
 process.env.ACA_STAGING_EMAIL_REQUEST_ID=String(id);
 // Hold one simulated delivery open while a second worker attempts the same row.
 let enter,release;
 const entered=new Promise(r=>{enter=r;}),gate=new Promise(r=>{release=r;});
 let concurrentSends=0;
 const first=deliverOne({pool,sendMail:async mail=>{concurrentSends++;enter();await gate;return sendMail(mail);}});
 try{
 await Promise.race([entered,first.then(()=>{throw Error("worker exited before send");})]);
 assert.equal(await deliverOne({pool,sendMail:async()=>{concurrentSends++;throw Error("duplicate send");}}),false);
 }finally{release();await first;}
 assert.equal(concurrentSends,1);
 assert.ok((await pool.query("SELECT delivered_at FROM aca_request_outbox WHERE request_id=$1",[id])).rows[0].delivered_at);
 console.log("Persistent uncertain reservation and concurrent worker exclusion passed");
 // Real PostgreSQL enforces the singleton staging attempt across distinct requests.
 // Roll back this synthetic cap exercise; no provider or hosted database is contacted.
 const capClient=await pool.connect();
 try {
  await capClient.query("BEGIN");
  await capClient.query("UPDATE public.aca_request_email_reservations SET staging_attempt=NULL WHERE request_id=$1 AND tenant_id=$2",[id,tenantId]);
  await capClient.query("UPDATE public.aca_request_email_reservations SET staging_attempt=true WHERE request_id=$1 AND tenant_id=$2",[uncertainId,tenantId]);
  await capClient.query("SAVEPOINT cap_conflict");
  await assert.rejects(capClient.query("UPDATE public.aca_request_email_reservations SET staging_attempt=true WHERE request_id=$1 AND tenant_id=$2",[id,tenantId]),e=>e.code==="23505");
  await capClient.query("ROLLBACK TO SAVEPOINT cap_conflict");
  assert.equal((await capClient.query("SELECT count(*)::int AS n FROM public.aca_request_email_reservations WHERE staging_attempt IS TRUE")).rows[0].n,1);
  await capClient.query("ROLLBACK");
 }finally{await capClient.query("ROLLBACK");capClient.release();}
 // Verify the same schema and entitlement cannot claim from a differently named database.
 const nonStaging=new Pool({connectionString:fixtureUrl("onboarding_test")});
 try{
 await nonStaging.query("CREATE TABLE IF NOT EXISTS public.aca_request_outbox(request_id bigint,tenant_id bigint,delivered_at timestamptz,created_at timestamptz DEFAULT now()); CREATE TABLE IF NOT EXISTS public.aca_notification_recipients(tenant_id bigint,email text,is_active boolean,verified_at timestamptz);");
 await nonStaging.query(fs.readFileSync("migrations/018_request_email_reservations.sql","utf8"));
 await nonStaging.query("INSERT INTO public.aca_request_outbox(request_id,tenant_id) VALUES($1,$2)",[id,tenantId]);
 await nonStaging.query("INSERT INTO public.aca_notification_recipients(tenant_id,email,is_active,verified_at) VALUES($1,$2,true,now())",[tenantId,email]);
 assert.equal(await deliverOne({pool:nonStaging,sendMail:async()=>{throw Error("non-staging send");}}),false);
 assert.equal((await nonStaging.query("SELECT count(*)::int AS n FROM public.aca_request_email_reservations")).rows[0].n,0);
 const commercialKeys=["ACA_STAGING_EMAIL_ONLY","ACA_PRODUCTION_EMAIL_ENABLED","RENDER_SERVICE_ID","ACA_PRODUCTION_EMAIL_DATABASE","ACA_STAGING_ACCEPTANCE_RUN","ACA_STAGING_ACCEPTANCE_SEND"];
 const savedCommercial=commercialKeys.map(k=>process.env[k]);
 try{
 commercialKeys.forEach(k=>delete process.env[k]);
 Object.assign(process.env,{ACA_PRODUCTION_EMAIL_ENABLED:"true",RENDER_SERVICE_ID:"srv-d3rfh8umcj7s73cj28c0",ACA_PRODUCTION_EMAIL_DATABASE:"wrong_database"});
 assert.equal(await deliverOne({pool:nonStaging,sendMail:async()=>{throw Error("wrong database");}}),false);
 process.env.ACA_PRODUCTION_EMAIL_DATABASE="onboarding_test";
 assert.equal(await deliverOne({pool,sendMail:async()=>{throw Error("staging crossover");}}),false);
 let commercialSends=0;
 const sender=async mail=>{commercialSends++;assert.equal(mail.to,email);return {accepted:[email]};};
 const outcomes=await Promise.all([deliverOne({pool:nonStaging,sendMail:sender}),deliverOne({pool:nonStaging,sendMail:sender})]);
 assert.equal(outcomes.filter(Boolean).length,1);
 assert.equal(commercialSends,1);
 const ledger=await nonStaging.query("SELECT state,staging_attempt FROM public.aca_request_email_reservations");
 assert.deepEqual(ledger.rows,[{state:"sent",staging_attempt:null}]);
 assert.ok((await nonStaging.query("SELECT delivered_at FROM public.aca_request_outbox WHERE request_id=$1 AND tenant_id=$2",[id,tenantId])).rows[0].delivered_at);
 assert.equal(await deliverOne({pool:nonStaging,sendMail:sender}),false);
 console.log("Commercial database fencing and concurrent single delivery passed");
 }finally{commercialKeys.forEach((k,i)=>{if(savedCommercial[i]===undefined)delete process.env[k];else process.env[k]=savedCommercial[i];});}
 }finally{await nonStaging.end();}
 // Correct fixture configuration cannot resend a reserved request.
 const scopeKeys=["ACA_STAGING_EMAIL_ONLY","ACA_STAGING_EMAIL_TENANT_ID","ACA_STAGING_EMAIL_REQUEST_ID","ACA_STAGING_EMAIL_RECIPIENT"];
 const priorScope=scopeKeys.map(k=>process.env[k]);
 try{
  [ "true",String(tenantId),String(id),email ].forEach((v,i)=>process.env[scopeKeys[i]]=v);
  assert.equal(await deliverOne({pool,sendMail:async()=>{throw Error("duplicate send");}}),false);
 }finally{scopeKeys.forEach((k,i)=>{if(priorScope[i]===undefined)delete process.env[k];else process.env[k]=priorScope[i];});}

 
 assert.equal(await deliverOne({pool,sendMail}),false);assert.equal(sent,1);
 const other=await pool.query("INSERT INTO master_tenants(business_name) VALUES('Other disposable tenant') RETURNING id");
 await prepareRouting(pool,{tenantId:other.rows[0].id,workflowId:"generic",phoneNumber:"+14165550124"});
 await pool.query("UPDATE tenant_workflow_configs SET is_active=TRUE; UPDATE tenant_phone_numbers SET is_active=TRUE");
 const otherContext=await resolve({calledNumber:"+14165550124",callSid});
 assert.equal(otherContext.tenantId,other.rows[0].id);
 const otherId=await saveConfirmedRequest(otherContext,intent.intent,slots,requestAdmission);
 assert.notEqual(otherId,id);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM aca_customer_requests WHERE id=$1 AND tenant_id=$2",[id,otherContext.tenantId])).rows[0].n,0);
 await assert.rejects(pool.query("INSERT INTO aca_request_outbox(request_id,tenant_id) VALUES($1,$2)",[id,other.rows[0].id]));

// Real PostgreSQL permission denial with a transaction-local disposable role.
 const permissionClient=await pool.connect();
 try {
 await permissionClient.query("BEGIN");
 await permissionClient.query("CREATE ROLE aca_ci_acceptance_fixture NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE");
 // PostgreSQL 17 does not grant SET permission to a non-superuser role creator by default.
 await permissionClient.query("GRANT aca_ci_acceptance_fixture TO CURRENT_USER WITH SET TRUE");
 await permissionClient.query("GRANT USAGE ON SCHEMA public TO aca_ci_acceptance_fixture");
 await permissionClient.query("GRANT SELECT ON public.master_tenants TO aca_ci_acceptance_fixture");
 await permissionClient.query("SET LOCAL ROLE aca_ci_acceptance_fixture");
 assert.equal((await permissionClient.query("SELECT current_user AS role")).rows[0].role,"aca_ci_acceptance_fixture");
 assert.ok((await permissionClient.query("SELECT count(*) FROM public.master_tenants")).rows.length===1);
 for(const sql of ["SELECT * FROM public.aca_business_identities","UPDATE public.master_tenants SET business_name='denied' WHERE false","DELETE FROM public.aca_customer_requests WHERE false","INSERT INTO public.aca_request_outbox(request_id,tenant_id) VALUES(0,0)"]){
 await permissionClient.query("SAVEPOINT denied_operation");
 await assert.rejects(permissionClient.query(sql),e=>e.code==="42501");
 await permissionClient.query("ROLLBACK TO SAVEPOINT denied_operation");
 }
 await permissionClient.query("ROLLBACK");
 assert.equal((await permissionClient.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname='aca_ci_acceptance_fixture'")).rows[0].n,0);
 console.log("Disposable restricted role: permitted read, four denied operations, rollback passed");
 }finally{await permissionClient.query("ROLLBACK");permissionClient.release();}
 
// Exercise every authored workflow against real PostgreSQL inside a rollback-only transaction.
 const fixtureClient=await pool.connect();
 try {
 await fixtureClient.query("BEGIN");
 const {workflowIds,buildWorkflowDefinition}=require("../src/voice/workflowDefinitionCatalog");
 const resolveFixture=createTenantResolver({query:fixtureClient.query.bind(fixtureClient)});
 assert.equal(workflowIds.filter(id=>id!=="generic").length,12);
 assert.equal(workflowIds.filter(id=>id==="generic").length,1);
 for(const [i,workflowId] of workflowIds.entries()){
 const schema=buildWorkflowDefinition(workflowId);
 const tenant=(await fixtureClient.query("INSERT INTO master_tenants(business_name) VALUES($1) RETURNING id",["Rollback fixture "+i])).rows[0].id;
 const phone="+1202555"+String(100+i).padStart(4,"0");
 await fixtureClient.query("INSERT INTO voice_workflow_definitions(workflow_id,version,schema_json,is_active) VALUES($1,$2,$3,true) ON CONFLICT(workflow_id,version) DO UPDATE SET is_active=true",[workflowId,schema.version,JSON.stringify(schema)]);
 await fixtureClient.query("INSERT INTO tenant_workflow_configs(tenant_id,workflow_id,workflow_version,is_active) VALUES($1,$2,$3,true)",[tenant,workflowId,schema.version]);
 await fixtureClient.query("INSERT INTO tenant_phone_numbers(phone_number,tenant_id,is_active) VALUES($1,$2,true)",[phone,tenant]);
 const input={calledNumber:phone,callSid:"CA"+i.toString(16).padStart(32,"0")};
 const ctx=await resolveFixture(input);
 assert.equal(ctx.ok,true);assert.equal(ctx.tenantId,tenant);assert.equal(ctx.clusterId,workflowId);
 assert.equal((await resolveFixture({...input,tenantId:tenantId})).reason,"UNTRUSTED_IDENTIFIER");
 const intent=ctx.schema.intents[0], values=Object.fromEntries(intent.required_slots.map(k=>[k,"Fixture "+k]));
 const q=fixtureClient.query.bind(fixtureClient);
 const rollbackAdmission={transact:work=>work(q)};
 const saved=await saveConfirmedRequest(ctx,intent.intent,values,rollbackAdmission);
 assert.equal(await saveConfirmedRequest(ctx,intent.intent,values,rollbackAdmission),saved);
 assert.equal((await q("SELECT count(*)::int AS n FROM aca_request_outbox WHERE request_id=$1 AND tenant_id=$2",[saved,tenant])).rows[0].n,1);
 assert.equal((await q("SELECT count(*)::int AS n FROM aca_customer_requests WHERE id=$1 AND tenant_id=$2",[saved,tenantId])).rows[0].n,0);
 await q("UPDATE tenant_workflow_configs SET is_active=false WHERE tenant_id=$1",[tenant]);
 assert.equal((await resolveFixture(input)).reason,"INACTIVE_WORKFLOW");
 }
 await fixtureClient.query("ROLLBACK");
 assert.equal((await fixtureClient.query("SELECT count(*)::int AS n FROM master_tenants WHERE business_name LIKE 'Rollback fixture %'")).rows[0].n,0);
 console.log("All 12 industry and generic workflow assignments, tenant isolation, durable request idempotency and rollback passed");
 }finally{await fixtureClient.query("ROLLBACK");fixtureClient.release();}
 
// Real HTTP routes, actual disposable PostgreSQL, no external email.
const crypto=require("node:crypto"),jwt=require("jsonwebtoken"),express=require("express");
const secret=crypto.randomBytes(48).toString("hex");
process.env.JWT_SECRET=secret;
process.env.ACA_VERIFIED_LOGIN_ENABLED="true";
const poolPath=require.resolve("../src/db/pool");
const previous=require.cache[poolPath];
require.cache[poolPath]={id:poolPath,filename:poolPath,loaded:true,exports:pool};
const app=express();app.use(express.json());app.use("/tenant",require("../src/routes/tenant"));
const server=app.listen(0,"127.0.0.1");
try{
 await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
 const origin="http://127.0.0.1:"+server.address().port;
 const request=async(path,token,body,localAddress="127.0.0.1")=>new Promise((resolve,reject)=>{
 const payload=body?JSON.stringify(body):null;
 const req=require("node:http").request(origin+path,{localAddress,method:body?"POST":"GET",headers:{...(token?{Authorization:"Bearer "+token}:{}),...(payload?{"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload)}:{})}},res=>{
 let data="";res.setEncoding("utf8");res.on("data",chunk=>data+=chunk);res.on("end",()=>{try{resolve({status:res.statusCode,body:JSON.parse(data)});}catch(e){reject(e);}});res.on("error",reject);
 });req.on("error",reject);req.setTimeout(5000,()=>req.destroy(new Error("HTTP test timeout")));req.end(payload);
 });
 const otherEmail="other-product@example.test";
 await pool.query("INSERT INTO aca_business_identities(email,tenant_id,verified_at,is_active) VALUES($1,$2,NOW(),true)",[otherEmail,otherContext.tenantId]);
 const {issueLogin}=require("../src/security/verifiedBusinessLogin");
 const login=async(email)=>{let code;await issueLogin({query,email,sendMail:async mail=>{code=mail.text.match(/[a-f0-9]{64}/)[0];}});assert.ok(code);const result=await request("/tenant/login/redeem",null,{token:code});assert.equal(result.status,200);return {token:result.body.token,code};};
 const a=await login(email),b=await login(otherEmail);
 assert.equal((await request("/tenant/profile",a.token)).body.profile.tenant_id,tenantId);
 assert.equal((await request("/tenant/profile",b.token)).body.profile.tenant_id,otherContext.tenantId);
 assert.deepEqual((await request("/tenant/requests",a.token)).body.requests.map(x=>String(x.id)).sort(),[String(id),String(uncertainId)].sort());
 assert.deepEqual((await request("/tenant/requests",b.token)).body.requests.map(x=>String(x.id)),[String(otherId)]);
 const routingA=await request("/tenant/routing/status",a.token),routingB=await request("/tenant/routing/status",b.token);
 assert.equal(routingA.status,200);assert.equal(routingB.status,200);
 assert.deepEqual(routingA.body.routing.map(x=>x.phone_number),["+14165550123"]);
 assert.deepEqual(routingB.body.routing.map(x=>x.phone_number),["+14165550124"]);
 assert.equal((await request("/tenant/profile?tenant_id="+otherContext.tenantId,a.token)).body.profile.tenant_id,tenantId);
 assert.equal((await request("/tenant/profile","invalid-token")).status,401);
 let expiredCode;await issueLogin({query,email,sendMail:async mail=>{expiredCode=mail.text.match(/[a-f0-9]{64}/)[0];}});
 assert.ok(expiredCode);
 await pool.query("UPDATE aca_login_challenges SET expires_at=NOW()-INTERVAL '1 second' WHERE token_hash=$1",[crypto.createHash("sha256").update(expiredCode).digest("hex")]);
 assert.equal((await request("/tenant/login/redeem",null,{token:expiredCode},"127.0.0.2")).status,401);
 assert.equal((await request("/tenant/login/redeem",null,{token:a.code},"127.0.0.2")).status,401);
 const forged=jwt.sign({tenant_id:otherContext.tenantId,sub:email,purpose:"verified_business"},secret,{algorithm:"HS256",issuer:"alphine-ai",audience:"aca-business",expiresIn:"1h"});
 assert.equal((await request("/tenant/profile",forged)).status,401);
 await pool.query("UPDATE aca_business_identities SET is_active=false WHERE email=$1",[email]);
 assert.equal((await request("/tenant/profile",a.token)).status,401);
 console.log("Authenticated HTTP acceptance: two identities, scoped profiles and requests, replay, mismatch and revocation passed");
}finally{await new Promise(resolve=>server.close(resolve));if(previous)require.cache[poolPath]=previous;else delete require.cache[poolPath];delete process.env.JWT_SECRET;delete process.env.ACA_VERIFIED_LOGIN_ENABLED;}
 }finally{for(const k of ["ACA_STAGING_EMAIL_ONLY","ACA_STAGING_EMAIL_TENANT_ID","ACA_STAGING_EMAIL_REQUEST_ID","ACA_STAGING_EMAIL_RECIPIENT"])delete process.env[k];await pool.end();}
});
