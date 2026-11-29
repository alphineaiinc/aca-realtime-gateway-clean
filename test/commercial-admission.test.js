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
test("commercial admission disabled preserves existing service and never calls entitlement provider",async()=>{
 const f=fixture(env,{entitlementGate:async()=>{throw Error("unexpected")}});assert.equal((await f.routing.consumeStart(await issue(f))).tenantId,7);
});
test("trusted entitlement gate applied at both grant issue and consumption",async()=>{
 let allowed=true;const calls=[];
 const f=fixture(env,{enforceEntitlement:true,entitlementGate:async tenant=>{calls.push(tenant);return {allowed:allowed&&tenant===7}}});
 const start=await issue(f);assert.deepEqual(calls,[7]);allowed=false;
 assert.equal(await f.routing.consumeStart(start),null);assert.deepEqual(calls,[7,7]);
 allowed=true;assert.equal(await f.routing.consumeStart(start),null);
 const body={AccountSid:account,CallSid:call(2),To:"+14165550102"};
 const res={status(code){this.code=code;return this},send(){return this}};
 await f.routing.voiceWebhook({body,headers:{"x-twilio-signature":twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN,env.TWILIO_VOICE_WEBHOOK_URL,body)}},res);
 assert.equal(res.code,403);assert.equal(f.grants.size,1);
});
test("enabled gate failure prevents issuance; valid matching tenant passes both checks",async()=>{
 const f=fixture(env,{enforceEntitlement:true,entitlementGate:async()=>({allowed:true})});assert.equal((await f.routing.consumeStart(await issue(f))).tenantId,7);
 const bad=fixture(env,{enforceEntitlement:true,entitlementGate:async()=>{throw Error("synthetic failure")}});
 const body={AccountSid:account,CallSid:call(3),To:"+14165550101"};const res={status(code){this.code=code;return this},send(){return this}};
 await bad.routing.voiceWebhook({body,headers:{"x-twilio-signature":twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN,env.TWILIO_VOICE_WEBHOOK_URL,body)}},res);
 assert.equal(res.code,403);assert.equal(bad.grants.size,0);
});
