"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");
const express = require("express");
const twilio = require("twilio");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { createTwilioRouting } = require("../src/voice/twilioRouting");
const { loadClusterSchema, validateWorkflowSchema } = require("../src/voice/clusterSchemaLoader");
const store = require("../src/voice/voiceSessionStore");
const account = `AC${"a".repeat(32)}`;
const call = (n) => `CA${String(n).padStart(32, "0")}`;
const stream = `MZ${"c".repeat(32)}`;
const env = { ACA_VOICE_NOTICE_VERSION: "fixture-v1", ACA_VOICE_NOTICE_TEXT_BY_LANGUAGE: JSON.stringify({"fr-CA":"Synthetic French fixture", "en-GB":"Synthetic English fixture"}), TWILIO_AUTH_TOKEN: "synthetic-auth-token", TWILIO_ACCOUNT_SID: account,
  TWILIO_VOICE_WEBHOOK_URL: "https://example.test/twilio/voice", TWILIO_STREAM_URL: "wss://example.test/ws/twilio-stream" };
function schema(id = "reusable_intake") {
  return { cluster_id: id, version: 1,
    slot_definitions: { request: { type: "string" } },
    intents: [{ intent: "capture_request", required_slots: ["request"], optional_slots: [], confirmation_slots: ["request"] }],
    intake_profile: { required: ["request"], optional: [], slotQuestions: { request: "What would you like help with?" } } };
}
function fixture(configuration = env, options = {}) {
  const phones = new Map([
    ["+14165550101", [{ tenant_id: 7, is_active: true, preferred_lang: "fr-CA", region: "CA" }]],
    ["+14165550102", [{ tenant_id: 9, is_active: true, preferred_lang: "en-GB", region: "GB" }]],
  ]);
  const workflows = new Map([7, 9].map((id) => [id, [{ workflow_id: "reusable_intake", workflow_version: 1,
    is_active: true, definition_active: true, schema_json: schema() }]]));
  const grants = new Map();
  const calls = [];
  let now = 0;
  async function query(sql, values) {
    calls.push({ sql, values });
    if (sql.includes("FROM public.tenant_phone_numbers")) return { rows: phones.get(values[0]) || [] };
    if (sql.includes("FROM public.tenant_workflow_configs")) return { rows: workflows.get(values[0]) || [] };
    if (sql.includes("INSERT INTO public.voice_stream_grants")) {
      const existing = [...grants.entries()].find(([, g]) => g.callSid === values[1]);
      if (existing) {
        const [key, g] = existing;
        if (g.used || g.expires <= now || g.accountSid !== values[2] || g.tenant_id !== values[3] || g.called_number !== values[4]) return { rows: [] };
        return { rows: [{ token_hash: key, token_ciphertext: g.ciphertext }] };
      }
      grants.set(values[0], { callSid: values[1], accountSid: values[2], tenant_id: values[3], called_number: values[4], expires: now + 60000, ciphertext: values[5] });
      return { rows: [{ token_hash: values[0], token_ciphertext: values[5] }] };
    }
    if (sql.includes("UPDATE public.voice_stream_grants")) {
      const g = grants.get(values[0]);
      if (!g || g.used || g.expires <= now || g.callSid !== values[1] || g.accountSid !== values[2]) return { rows: [] };
      g.used = true;
      return { rows: [{ tenant_id: g.tenant_id, called_number: g.called_number }] };
    }
    throw new Error("Unexpected DB query");
  }
  const resolve = createTenantResolver({ query });
  return { phones, workflows, grants, calls, resolve, routing: createTwilioRouting({ query, resolve, env: configuration, ...options }), advance: (n) => { now += n; } };
}
async function issue(f, n = 1, to = "+14165550101") {
  const body = { AccountSid: account, CallSid: call(n), To: to };
  let xml;
  const res = { status(code) { this.code = code; return this; }, type() { return this; }, send(value) { xml = value; return this; } };
  await f.routing.voiceWebhook({ body, headers: { "x-twilio-signature": twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN, env.TWILIO_VOICE_WEBHOOK_URL, body) } }, res);
  assert.equal(res.code, 200, xml);
  assert.ok(xml.indexOf("<Say ") >= 0 && xml.indexOf("</Say>") < xml.indexOf("<Connect>"), xml);
  const token = xml.match(/name="routingToken" value="([^"]+)"/)[1];
  assert.ok(xml.includes('name="calledNumber" value="+14165550101"') || to !== "+14165550101");
  return { callSid: body.CallSid, accountSid: account, streamSid: stream, customParameters: { routingToken: token } };
}
const {Pool}=require("pg");
const {createSubscriptionLifecycle}=require("../src/brain/subscriptionLifecycle");
test("abandoned reservation recovery and actual synthetic lifecycle to Twilio admission",async t=>{
 const pool=new Pool({connectionString:"postgres://lifecycle_fixture:lifecycle_fixture_only@127.0.0.1:5432/lifecycle_fixture",connectionTimeoutMillis:5000});
 t.after(()=>pool.end());
 await pool.query("CREATE TABLE public.master_tenants(id INTEGER PRIMARY KEY); INSERT INTO public.master_tenants VALUES(7),(9); CREATE TABLE public.aca_stripe_invoice_bindings(tenant_id integer,stripe_customer_id text,livemode boolean)");
 await pool.query(fs.readFileSync("migrations/draft_aca_stripe_customer_identity.sql","utf8"));
 await pool.query(fs.readFileSync("migrations/draft_aca_subscription_operations.sql","utf8"));
 await pool.query("INSERT INTO aca_stripe_customer_identity VALUES(7,'cus_seven',false),(9,'cus_nine',false)");
 let calls=0,entered,release;const started=new Promise(r=>entered=r),hold=new Promise(r=>release=r);
 const result=i=>({...i,subscriptionId:i.subscriptionId||"sub_seven",status:i.action==="cancel"?"canceled":"active"});
 const run=createSubscriptionLifecycle({pool,policies:[{tenantId:7,priceId:"price_fixture"}],syntheticEnabled:true,execute:async i=>{calls++;if(i.action==="renew"){entered();await hold;}return result(i)},reconcile:async i=>result(i)});
 const req=(action,n)=>({tenantId:7,action,operationId:"fixture_operation_"+n});
 const f=fixture(env,{enforceEntitlement:true,entitlementGate:run.authorizeSynthetic});
 await pool.query("INSERT INTO aca_subscription_operations(tenant_id,customer_id,operation_id,action,price_id) VALUES(7,'cus_seven','fixture_operation_1','create','price_fixture')");
 assert.equal((await run.recover(req("create",1))).status,"uncertain");
 assert.equal((await run.reconcile(req("create",1))).status,"confirmed");assert.equal(calls,0);
 assert.equal((await f.routing.consumeStart(await issue(f,1))).tenantId,7);
 const pending=await issue(f,2);const renewal=run(req("renew",2));
 try{await Promise.race([started,renewal.then(()=>{throw Error("not started")})]);assert.equal((await run.recover(req("renew",2))).status,"worker_active");assert.equal(await f.routing.consumeStart(pending),null);}finally{release()}
 assert.equal((await renewal).status,"confirmed");
 assert.equal((await f.routing.consumeStart(await issue(f,3))).tenantId,7);
 const cancelPending=await issue(f,4);assert.equal((await run(req("cancel",3))).status,"confirmed");assert.equal(await f.routing.consumeStart(cancelPending),null);assert.equal(calls,2);
});
