"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),Module=require("node:module");
const {Pool}=require("pg"),jwt=require("jsonwebtoken"),express=require("express");
test("mounted tenant dashboard routes enforce actual PostgreSQL isolation and truthful history",async t=>{
 const pool=new Pool({connectionString:"postgres://history_fixture:history_fixture_only@127.0.0.1:5432/history_fixture",connectionTimeoutMillis:5000});
 t.after(()=>pool.end());
 await pool.query("CREATE TABLE public.master_tenants(id INTEGER PRIMARY KEY); INSERT INTO public.master_tenants VALUES(1),(2); CREATE TABLE public.voice_workflow_definitions(workflow_id TEXT,version INTEGER,PRIMARY KEY(workflow_id,version)); INSERT INTO public.voice_workflow_definitions VALUES('fixture',1); CREATE TABLE public.aca_business_identities(email TEXT PRIMARY KEY,tenant_id INTEGER NOT NULL,is_active BOOLEAN NOT NULL); INSERT INTO public.aca_business_identities VALUES('one@example.test',1,true),('two@example.test',2,true); CREATE TABLE public.analytics_events(id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tenant_id INTEGER,event_type TEXT,quantity NUMERIC,unit TEXT,meta JSONB,created_at TIMESTAMP DEFAULT NOW())");
 await pool.query(fs.readFileSync("migrations/009_customer_requests.sql","utf8"));
 const shared="CA"+"a".repeat(32),only="CA"+"b".repeat(32),requestOnly="CA"+"c".repeat(32);
 for(const [tenant,call,intent] of [[1,shared,"tenant_one"],[2,shared,"tenant_two"],[1,requestOnly,"request_only"]]){
  const r=await pool.query("INSERT INTO aca_customer_requests(tenant_id,call_sid,workflow_id,workflow_version,intent,details) VALUES($1,$2,'fixture',1,$3,'{\"private\":\"secret fixture\"}') RETURNING id",[tenant,call,intent]);
  await pool.query("INSERT INTO aca_request_outbox(request_id,tenant_id) VALUES($1,$2)",[r.rows[0].id,tenant]);
 }
 for(const [tenant,call,kind] of [[1,shared,"voice_seconds"],[2,shared,"voice_seconds"],[1,only,"voice_seconds"],[1,shared,"ai_tokens"]])await pool.query("INSERT INTO analytics_events(tenant_id,event_type,quantity,unit,meta) VALUES($1,'ACA_VERIFIED_USAGE',12,$2,jsonb_build_object('event_id',$3::text))",[tenant,kind,call]);
 const previous=process.env.JWT_SECRET;process.env.JWT_SECRET="synthetic-history-fixture-only-not-real";
 t.after(()=>{if(previous===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=previous});
 const original=Module._load;
 Module._load=function(request,parent){if(request==="../db/pool")return pool;return original.apply(this,arguments)};
 t.after(()=>{Module._load=original});
 const app=express();app.use("/tenant",require("../src/routes/tenant"));
 const server=app.listen(0,"127.0.0.1");t.after(()=>new Promise(r=>server.close(r)));await new Promise(r=>server.once("listening",r));
 const base="http://127.0.0.1:"+server.address().port+"/tenant";
 const token=(tenant,sub)=>jwt.sign({tenant_id:tenant,sub,purpose:"verified_business"},process.env.JWT_SECRET,{algorithm:"HS256",issuer:"alphine-ai",audience:"aca-business",expiresIn:"5m"});
 const one=token(1,"one@example.test"),two=token(2,"two@example.test");
 const get=(path,auth)=>fetch(base+path,{headers:auth?{Authorization:"Bearer "+auth}:{}});
 const a=await get("/call-history",one);assert.equal(a.status,200);assert.equal(a.headers.get("cache-control"),"no-store");const history=await a.json();assert.equal(history.coverage,"metered_calls_only");assert.equal(history.calls.length,2);assert.equal(history.calls.filter(x=>x.intent==="tenant_one").length,1);assert.equal(history.calls.filter(x=>x.requestStatus==="no_recorded_request").length,1);
 assert.ok(!JSON.stringify(history).includes(shared));assert.ok(!JSON.stringify(history).includes("tenant_two"));assert.ok(!JSON.stringify(history).includes("secret fixture"));
 const b=await get("/call-history",two);assert.equal(b.status,200);assert.deepEqual((await b.json()).calls.map(x=>x.intent),["tenant_two"]);
 const overview=await get("/request-overview",one);assert.equal(overview.status,200);const requests=(await overview.json()).requests;assert.equal(requests.length,2);assert.ok(requests.every(x=>x.status==="request_recorded"));assert.ok(!JSON.stringify(requests).includes("secret fixture"));
 assert.equal((await get("/call-history?tenant_id=2",one)).status,400);
 assert.equal((await get("/call-history")).status,401);
 assert.equal((await get("/call-history",token(2,"one@example.test"))).status,401);
 await pool.query("UPDATE aca_business_identities SET is_active=false WHERE tenant_id=1");
 assert.equal((await get("/call-history",one)).status,401);
});
