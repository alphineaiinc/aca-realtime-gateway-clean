"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const { PGlite } = require("@electric-sql/pglite");
const {reconcileSubscriptionOne}=require("../src/brain/stripeSubscriptionReconciliation");
const {createSubscriptionOverview}=require("../src/brain/subscriptionOverview");
test("actual PostgreSQL subscription observations isolate tenants, reject ambiguous evidence and never grant access",async t=>{
 const pool=new PGlite();
 t.after(()=>pool.close());
 await pool.exec("CREATE TABLE public.master_tenants(id INTEGER PRIMARY KEY); INSERT INTO public.master_tenants VALUES(1),(2); CREATE TABLE public.aca_stripe_invoice_bindings(tenant_id integer,stripe_customer_id text,livemode boolean); CREATE TABLE public.aca_stripe_webhook_events(event_id text PRIMARY KEY)");
 await pool.exec(fs.readFileSync("migrations/draft_aca_stripe_customer_identity.sql","utf8"));
 await pool.exec(fs.readFileSync("migrations/013_stripe_event_inbox.sql","utf8"));
 await pool.exec("ALTER TABLE aca_stripe_event_inbox ADD COLUMN reconciliation_outcome text");
 await pool.exec(fs.readFileSync("migrations/draft_aca_stripe_financial_authority.sql","utf8"));
 await pool.query("INSERT INTO aca_stripe_customer_identity VALUES(1,'cus_one',true),(2,'cus_two',true),(1,'cus_test',false)");
 await pool.exec(`INSERT INTO aca_stripe_provider_authority
   SELECT tenant_id,stripe_customer_id,livemode,'acct_fixture','usd' FROM aca_stripe_customer_identity;
   INSERT INTO aca_stripe_subscription_lifecycle
   (subscription_id,tenant_id,stripe_customer_id,livemode,provider_account,currency)
   SELECT id,1,'cus_one',true,'acct_fixture','usd' FROM unnest(ARRAY['sub_a','sub_b','sub_c','sub_d','sub_e','sub_f']) AS id;
   INSERT INTO aca_stripe_subscription_lifecycle
   (subscription_id,tenant_id,stripe_customer_id,livemode,provider_account,currency)
   VALUES ('sub_other',2,'cus_two',true,'acct_fixture','usd');`);
 let n=0;
 async function event(customer,id,status,created,extra={}){
 const eventId="evt_"+(++n);const payload={id:eventId,type:"customer.subscription.updated",livemode:true,created,data:{object:{id,object:"subscription",customer,currency:"usd",status}},...extra};
 await pool.query("INSERT INTO aca_stripe_webhook_events VALUES($1)",[eventId]);
 await pool.query("INSERT INTO aca_stripe_event_inbox(event_id,payload,provider_account) VALUES($1,$2,'acct_fixture')",[eventId,payload]);
 }
 await event("cus_one","sub_a","active",200);
 await event("cus_one","sub_a","trialing",100);
 await event("cus_one","sub_b","active",300);
 await event("cus_one","sub_b","past_due",300);
 await event("cus_one","sub_c","active",400);
 await event("cus_one","sub_c","canceled",500,{type:"customer.subscription.deleted"});
 await event("cus_two","sub_other","unpaid",600);
 await event("cus_test","sub_test","active",700,{livemode:false});
 await event("cus_one","sub_connected","active",700,{account:"acct_other"});
 await event("cus_one","sub_d","active",800);
 await event("cus_one","sub_d","active","bad");
 await event("cus_one","sub_e","canceled",900,{type:"customer.subscription.deleted"});
 await event("cus_one","sub_e","active",901);
 await event("cus_one","sub_f","active",910);
 await event("cus_two","sub_f","past_due",911);
 const client={query:pool.query.bind(pool),release() {}};
 for(let i=0;i<n;i++) await reconcileSubscriptionOne({connect:async()=>client});
 const run=createSubscriptionOverview(pool.query.bind(pool));
 async function invoke(tenant_id,query={}){const out={code:200};const res={set:(k,v)=>{out[k]=v;return res},status:c=>{out.code=c;return res},json:b=>{out.body=b;return res}};await run({tenant_id,query},res);return out;}
 const a=await invoke(1);assert.equal(a.code,200);assert.deepEqual(a.body.subscriptions.map(x=>x.observedStatus),["active","unknown","canceled","unknown","unknown","active"]);assert.equal(a.body.subscriptions[0].observedAt,"200");assert.equal(a.body.entitlementsGranted,false);assert.equal(a.body.authoritativeCurrentState,false);assert.ok(!JSON.stringify(a.body).includes("cus_"));assert.ok(!JSON.stringify(a.body).includes("sub_"));assert.equal(a["Cache-Control"],"private, no-store");
 assert.deepEqual((await invoke(2)).body.subscriptions.map(x=>x.observedStatus),["unpaid"]);
 assert.equal((await invoke(1,{tenant_id:2})).code,400);assert.equal((await invoke(null)).code,401);
 assert.equal((await pool.query("SELECT count(*)::int n FROM aca_stripe_event_inbox")).rows[0].n,n);
});
