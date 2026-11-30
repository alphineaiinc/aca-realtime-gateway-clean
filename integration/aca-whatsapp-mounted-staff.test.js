"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {Pool}=require("pg"),express=require("express"),jwt=require("jsonwebtoken");
test("actual mounted staff routes authenticate and rate limit before database work",async t=>{
 const pool=new Pool({connectionString:"postgres://restore_fixture:restore_fixture_only@127.0.0.1:5432/restore_fixture"});
 t.after(()=>pool.end());
 await pool.query("CREATE TABLE public.aca_business_identities(tenant_id integer,email text,is_active boolean); INSERT INTO public.aca_business_identities VALUES(1,'fixture-a@example.invalid',true),(2,'fixture-b@example.invalid',true); CREATE TABLE public.aca_whatsapp_escalations(escalation_id bigint PRIMARY KEY,tenant_id integer,account_id text,message_id text,created_at timestamptz DEFAULT now(),assigned_to text,resolved_at timestamptz); CREATE TABLE public.aca_whatsapp_inbound(account_id text,message_id text,tenant_id integer,workflow_id text,workflow_status text); INSERT INTO aca_whatsapp_escalations(escalation_id,tenant_id,account_id,message_id) VALUES(1,1,'100','wamid.fixture'); INSERT INTO aca_whatsapp_inbound VALUES('100','wamid.fixture',1,'fixture','staff_review')");
 const secret="synthetic_mounted_route_fixture_only_no_provider";
 const oldSecret=process.env.JWT_SECRET;process.env.JWT_SECRET=secret;t.after(()=>{if(oldSecret===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=oldSecret;});
 let authQueries=0;
 const poolPath=require.resolve("../src/db/pool");
 require.cache[poolPath]={id:poolPath,filename:poolPath,loaded:true,exports:{query:(...args)=>{authQueries++;return pool.query(...args)}}};
 t.after(()=>{delete require.cache[poolPath]});
 const {createHandoffRouter}=require("../src/messaging/whatsappHandoff");
 const {createStaffRouter}=require("../src/messaging/whatsappStaffOverview");
 const app=express();app.use(express.json());app.use("/disabled",createHandoffRouter({query:pool.query.bind(pool)}));app.use("/staff",createStaffRouter({query:pool.query.bind(pool),enabled:true}));app.use("/handoff",createHandoffRouter({query:pool.query.bind(pool),syntheticEnabled:true}));
 const server=app.listen(0,"127.0.0.1");await new Promise(resolve=>server.once("listening",resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url="http://127.0.0.1:"+server.address().port;
 const token=(tenant_id,sub)=>jwt.sign({purpose:"verified_business",tenant_id},secret,{algorithm:"HS256",issuer:"alphine-ai",audience:"aca-business",subject:sub,expiresIn:120});
 const own=token(1,"fixture-a@example.invalid"),other=token(2,"fixture-b@example.invalid");
 const call=(path,method="GET",bearer)=>fetch(url+path,{method,headers:bearer?{authorization:"Bearer "+bearer}:{}});
 assert.equal((await call("/disabled/1/assign","POST",own)).status,404);
 assert.equal((await call("/staff")).status,401);
 assert.equal((await call("/handoff/1/assign","POST","invalid")).status,401);
 assert.equal((await call("/handoff/1/assign","POST",other)).status,409);
 const overview=await call("/staff","GET",other);assert.equal(overview.status,200);assert.deepEqual((await overview.json()).escalations,[]);
 assert.equal((await call("/handoff/1/assign","POST",own)).status,200);
 assert.equal((await call("/handoff/1/resolve","POST",other)).status,409);
 assert.equal((await call("/handoff/1/resolve","POST",own)).status,200);
 await pool.query("UPDATE aca_business_identities SET is_active=false WHERE tenant_id=1");
 assert.equal((await call("/staff","GET",own)).status,401);
 let blocked=false;
 for(let i=0;i<65;i++){const before=authQueries;const response=await call("/staff","GET",other);if(response.status===429){assert.equal(authQueries,before);blocked=true;break;}assert.equal(response.status,200);await response.text();}
 assert.equal(blocked,true);
 assert.ok((await call("/staff","GET",other)).status===429);
 let handoffBlocked=false;
 for(let i=0;i<65;i++){const before=authQueries;const response=await call("/handoff/1/assign","POST",other);if(response.status===429){assert.equal(authQueries,before);handoffBlocked=true;break;}assert.equal(response.status,409);await response.text();}
 assert.equal(handoffBlocked,true);assert.equal((await call("/handoff/1/resolve","POST",other)).status,429);
});
