"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {Pool}=require("pg");
const {createPeriodOverview}=require("../src/brain/billingPeriodOverview");
test("actual PostgreSQL metered estimates use tenant and immutable period pricing without writes",async t=>{
 const pool=new Pool({connectionString:"postgres://billing_fixture:billing_fixture_only@127.0.0.1:5432/billing_fixture",connectionTimeoutMillis:5000});
 t.after(()=>pool.end());
 await pool.query("CREATE TABLE public.master_tenants(id INTEGER PRIMARY KEY); INSERT INTO public.master_tenants VALUES(1),(2),(3); CREATE TABLE public.analytics_events(id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tenant_id INTEGER,event_type TEXT,quantity NUMERIC,unit TEXT,meta JSONB,created_at TIMESTAMP)");
 await pool.query(fs.readFileSync("migrations/draft_aca_period_pricing.sql","utf8"));
 await pool.query("INSERT INTO public.aca_period_pricing VALUES(1,'2026-10-01',30,100),(2,'2026-10-01',90,200)");
 await pool.query("INSERT INTO public.analytics_events(tenant_id,event_type,quantity,unit,created_at) VALUES (1,'ACA_VERIFIED_USAGE',120,'voice_seconds','2026-10-01'),(1,'ACA_VERIFIED_USAGE',1000,'ai_tokens','2026-10-31 23:59:59'),(1,'ACA_VERIFIED_USAGE',90000,'voice_seconds','2026-11-01'),(1,'untrusted',99999,'voice_seconds','2026-10-02'),(2,'ACA_VERIFIED_USAGE',60,'voice_seconds','2026-10-01'),(3,'ACA_VERIFIED_USAGE',60,'voice_seconds','2026-10-01')");
 const run=createPeriodOverview(pool.query.bind(pool),()=>Date.parse("2026-11-29T00:00:00Z"));
 async function invoke(tenant_id,query={period:"2026-10"}){const out={code:200};const res={set:(k,v)=>{out[k]=v;return res},status:c=>{out.code=c;return res},json:b=>{out.body=b;return res}};await run({tenant_id,query},res);return out;}
 const a=await invoke(1);assert.equal(a.code,200);assert.equal(a.body.estimatedAmount,"0.70");assert.equal(a.body.voiceSeconds,"120");assert.equal(a.body.aiTokens,"1000");assert.equal(a.body.invoiceIssued,false);assert.equal(a["Cache-Control"],"private, no-store");
 assert.equal((await invoke(2)).body.estimatedAmount,"0.90");assert.equal((await invoke(3)).body.status,"pricing_unavailable");assert.equal((await invoke(3)).body.estimatedAmount,null);
 assert.equal((await invoke(1,{period:"2026-11"})).body.closed,false);
 for(const query of [{period:"2026-13"},{period:"2026-12"},{period:"2026-10",tenant_id:"2"},{period:"2026-10",minuteRateCents:"0"},{period:["2026-10"]}])assert.equal((await invoke(1,query)).code,400);
 assert.equal((await invoke(null)).code,401);
 assert.equal((await pool.query("SELECT count(*)::int n FROM public.analytics_events")).rows[0].n,6);
 assert.equal((await pool.query("SELECT count(*)::int n FROM public.aca_period_pricing")).rows[0].n,2);
});
