"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),Module=require("node:module");
const jwt=require("jsonwebtoken"),express=require("express");
const {createRequestOverview}=require("../src/voice/requestOverview");
test("actual verified business middleware and overview enforce tenant and minimize data",async t=>{
 const previous=process.env.JWT_SECRET;process.env.JWT_SECRET="synthetic-dashboard-test-only-not-a-real-secret";
 t.after(()=>{if(previous===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=previous});
 const queries=[];let unavailable=false;
 const query=async(sql,args)=>{
  queries.push({sql,args});
  if(sql.includes("aca_business_identities"))return {rows:args[0]==="active"+args[1]+"@example.test"?[{tenant_id:args[1]}]:[]};
  assert.match(sql,/WHERE r\.tenant_id=\$1/);assert.match(sql,/o\.tenant_id=r\.tenant_id/);assert.match(sql,/LIMIT 100/);
  if(unavailable)throw Error("synthetic private error");
  return {rows:[{id:String(args[0]),workflow_id:"fixture",intent:"capture_request",created_at:"2026-01-01",notification_status:"notification_unconfirmed",details:{phone:"private"},call_sid:"private"}]};
 };
 const original=Module._load,target=require.resolve("../src/security/verifiedBusinessMiddleware");
 Module._load=function(request,parent){if(parent?.filename===target&&request==="../db/pool")return {query};return original.apply(this,arguments)};
 t.after(()=>{Module._load=original;delete require.cache[target]});
 const app=express();app.get("/overview",require(target).verifiedBusiness,createRequestOverview(query));
 const server=app.listen(0,"127.0.0.1");t.after(()=>new Promise(r=>server.close(r)));
 await new Promise(r=>server.once("listening",r));
 const url="http://127.0.0.1:"+server.address().port+"/overview";
 const token=(id,extra={})=>jwt.sign({tenant_id:id,purpose:"verified_business",sub:"active"+id+"@example.test",...extra},process.env.JWT_SECRET,{algorithm:"HS256",issuer:"alphine-ai",audience:"aca-business",expiresIn:"5m"});
 const get=(auth,suffix="")=>fetch(url+suffix,{headers:auth?{Authorization:"Bearer "+auth}:{}});
 for(const id of [1,2]){const r=await get(token(id));assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"no-store");const data=await r.json();assert.equal(data.requests[0].id,String(id));assert.equal(data.requests[0].status,"request_recorded");assert.equal(data.coverage,"recorded_requests_only");assert.ok(!JSON.stringify(data).includes("private"));}
 assert.equal((await get(token(1),"?tenant_id=2")).status,400);
 assert.equal((await get()).status,401);
 assert.equal((await get(token(1,{sub:"revoked@example.test"}))).status,401);
 assert.equal((await get(token(1,{purpose:"admin"}))).status,401);
 unavailable=true;const r=await get(token(1));assert.equal(r.status,503);assert.ok(!(await r.text()).includes("private"));
 assert.deepEqual(queries.filter(x=>x.sql.includes("FROM public.aca_customer_requests")).map(x=>x.args),[[1],[2],[1]]);
});
test("customer UI uses same-origin endpoints and safe text rendering",()=>{
 const fs=require("node:fs"),src=fs.readFileSync("public/customer-dashboard/app.js","utf8"),html=fs.readFileSync("public/customer-dashboard/index.html","utf8");
 assert.match(src,/\/tenant\/request-overview/);assert.match(src,/cell\.textContent/);assert.match(src,/current!==generation/);assert.doesNotMatch(src,/innerHTML|insertAdjacentHTML|localStorage|sessionStorage/);assert.doesNotMatch(html,/https?:\/\//);assert.match(html,/not a complete call history/);
});
