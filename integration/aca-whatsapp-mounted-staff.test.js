"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {openFixture}=require("./aca052-fixture");
const {Pool}=require("pg"),express=require("express"),jwt=require("jsonwebtoken");
test("actual mounted staff routes authenticate and rate limit before database work",async t=>{
 const admin=await openFixture(t,"staff");
 await admin.query(`
  INSERT INTO public.aca_whatsapp_inbound(account_id,message_id,number_id,tenant_id,sender,pending_text)
   VALUES ('100','wamid.fixture','200',1,'14165550101','synthetic');
  INSERT INTO public.aca_whatsapp_escalations(account_id,message_id,tenant_id) VALUES ('100','wamid.fixture',1);
  CREATE ROLE aca052_staff_adapter LOGIN;
  CREATE ROLE aca052_unrelated LOGIN;
  GRANT USAGE ON SCHEMA public TO aca052_staff_adapter;
  GRANT SELECT (email,tenant_id,is_active) ON public.aca_business_identities TO aca052_staff_adapter;
  GRANT SELECT (account_id,message_id,tenant_id,workflow_id,workflow_status)
   ON public.aca_whatsapp_inbound TO aca052_staff_adapter;
  GRANT SELECT ON public.aca_whatsapp_escalations TO aca052_staff_adapter;
  GRANT EXECUTE ON FUNCTION public.aca052_change_handoff(integer,text,bigint,text) TO aca052_staff_adapter;`);
 const pool=new Pool({database:"aca052_test_staff",user:"aca052_staff_adapter",statement_timeout:10000});
 t.after(()=>pool.end());
 const secret="synthetic_mounted_route_fixture_only_no_provider";
 const oldSecret=process.env.JWT_SECRET;process.env.JWT_SECRET=secret;t.after(()=>{if(oldSecret===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=oldSecret;});
 let authQueries=0;
 const poolPath=require.resolve("../src/db/pool");
 require.cache[poolPath]={id:poolPath,filename:poolPath,loaded:true,exports:{query:(...args)=>{authQueries++;return pool.query(...args)}}};
 t.after(()=>{delete require.cache[poolPath]});
 const {createHandoffRouter}=require("../src/messaging/whatsappHandoff");
 const {createStaffRouter}=require("../src/messaging/whatsappStaffOverview");
 const app=express();app.use(express.json());app.use("/disabled-overview",createStaffRouter({query:pool.query.bind(pool)}));app.use("/disabled",createHandoffRouter({query:pool.query.bind(pool)}));app.use("/staff",createStaffRouter({query:pool.query.bind(pool),enabled:true}));app.use("/handoff",createHandoffRouter({query:pool.query.bind(pool),syntheticEnabled:true}));
 const server=app.listen(0,"127.0.0.1");await new Promise(resolve=>server.once("listening",resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url="http://127.0.0.1:"+server.address().port;
 const token=(tenant_id,sub,expiresIn=120,purpose="verified_business")=>jwt.sign({purpose,tenant_id},secret,{algorithm:"HS256",issuer:"alphine-ai",audience:"aca-business",subject:sub,expiresIn});
 const own=token(1,"fixture-a@example.invalid"),other=token(2,"fixture-c@example.invalid");
 const call=(path,method="GET",bearer,body)=>fetch(url+path,{method,headers:{
  ...(bearer?{authorization:"Bearer "+bearer}:{}),...(body?{"content-type":"application/json"}:{})},
  body:body?JSON.stringify(body):undefined});
 assert.equal((await call("/disabled/1/assign","POST",own)).status,404);
 assert.equal((await call("/staff")).status,401);
 assert.equal((await call("/handoff/1/assign","POST","invalid")).status,401);
 assert.equal((await call("/handoff/1/assign","POST",other)).status,409);
 const overview=await call("/staff","GET",other);assert.equal(overview.status,200);assert.deepEqual((await overview.json()).escalations,[]);
 await t.test("new middleware rejects expired, wrong-purpose and mismatched identities",async()=>{
  const before=authQueries;
  assert.equal((await call("/staff","GET",token(1,"fixture-a@example.invalid",-1))).status,401);
  assert.equal((await call("/staff","GET",token(1,"fixture-a@example.invalid",120,"partner"))).status,401);
  assert.equal(authQueries,before);
  assert.equal((await call("/staff","GET",token(2,"fixture-a@example.invalid"))).status,401);
 });
 await t.test("same-tenant overview and caller override rejection",async()=>{
  assert.equal((await call("/disabled-overview","GET",own)).status,404);
  const response=await call("/staff","GET",own);
  assert.match(response.headers.get("ratelimit"),/limit=60/);
  const ownOverview=await response.json();
  assert.equal(ownOverview.escalations[0].id,"1");
  assert.equal(Object.hasOwn(ownOverview.escalations[0],"sender"),false);
  assert.equal((await call("/staff?tenant_id=2","GET",own)).status,400);
  assert.equal((await call("/handoff/1/assign","POST",own,{tenant_id:2,assigned_to:"fixture-c@example.invalid"})).status,400);
 });
 assert.equal((await call("/handoff/1/assign","POST",own)).status,200);
 assert.equal((await call("/handoff/1/resolve","POST",other)).status,409);
 assert.equal((await call("/handoff/1/resolve","POST",own)).status,200);
 await admin.query("UPDATE aca_business_identities SET is_active=false WHERE tenant_id=1");
 assert.equal((await call("/staff","GET",own)).status,401);
 await t.test("role privileges and foreign keys preserve ACA087 and tenant authority",async()=>{
  await assert.rejects(pool.query("SELECT pending_text FROM public.aca_whatsapp_inbound"),{code:"42501"});
  await assert.rejects(pool.query("SELECT * FROM public.aca_partner_owner_approvals"),{code:"42501"});
  await assert.rejects(pool.query("INSERT INTO public.aca_partner_inactive_registrations DEFAULT VALUES"),{code:"42501"});
  await assert.rejects(pool.query("SELECT * FROM public.aca087_register_inactive(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)"),{code:"42501"});
  await assert.rejects(pool.query("UPDATE public.aca_business_identities SET is_active=true"),{code:"42501"});
  await assert.rejects(pool.query("UPDATE public.aca_whatsapp_escalations SET assigned_to=NULL"),{code:"42501"});
  await assert.rejects(admin.query("UPDATE public.aca_whatsapp_escalations SET assigned_to='fixture-c@example.invalid'"),{code:"23503"});
  const {rows:[acl]}=await admin.query(`SELECT count(*)::int AS leaked FROM pg_class c
   CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.relnamespace='public'::regnamespace
   AND c.relname LIKE 'aca_whatsapp_%' AND a.grantee=0`);
  assert.equal(acl.leaked,0);
  const {rows:[privileges]}=await admin.query(`SELECT
   has_table_privilege('aca052_unrelated','public.aca_whatsapp_escalations','SELECT,UPDATE') AS unrelated,
   has_any_column_privilege('aca052_staff_adapter','public.aca_whatsapp_inbound','UPDATE') AS staff_inbound_write,
   has_function_privilege('aca052_unrelated','public.aca052_change_handoff(integer,text,bigint,text)','EXECUTE') AS unrelated_execute,
   pg_has_role('aca052_staff_adapter','aca052_unrelated','MEMBER') AS inherited`);
  assert.deepEqual(privileges,{unrelated:false,staff_inbound_write:false,unrelated_execute:false,inherited:false});
  t.diagnostic(JSON.stringify({acl,privileges}));
 });
 let blocked=false;
 for(let i=0;i<65;i++){const before=authQueries;const response=await call("/staff","GET",other);if(response.status===429){assert.equal(authQueries,before);blocked=true;break;}assert.equal(response.status,200);await response.text();}
 assert.equal(blocked,true);
 assert.ok((await call("/staff","GET",other)).status===429);
 let handoffBlocked=false;
 for(let i=0;i<65;i++){const before=authQueries;const response=await call("/handoff/1/assign","POST",other);if(response.status===429){assert.equal(authQueries,before);handoffBlocked=true;break;}assert.equal(response.status,409);await response.text();}
 assert.equal(handoffBlocked,true);assert.equal((await call("/handoff/1/resolve","POST",other)).status,429);
});
