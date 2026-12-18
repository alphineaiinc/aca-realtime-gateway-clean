"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");
const { PGlite } = require("@electric-sql/pglite");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const twilio = require("twilio");
const { isolated } = require("./helpers/isolated.cjs");
const { voiceConnection } = require("../src/db/inboundVoice");
const host = "ep-jolly-band-ahoe2j5p.c-3.us-east-1.aws.neon.tech";
const source = "postgresql://fixture:fixture@" + host + "/neondb?sslmode=require";
const env = { RENDER_SERVICE_ID: "srv-d3rfh8umcj7s73cj28c0", DATABASE_URL: source,
  TWILIO_AUTH_TOKEN: "fixture", TWILIO_ACCOUNT_SID: "AC" + "1".repeat(32),
  TWILIO_VOICE_WEBHOOK_URL: "https://example.test/twilio/voice",
  TWILIO_STREAM_URL: "wss://example.test/ws/twilio-stream" };

test("only Ohio inbound voice selects aca_main, retaining endpoint and TLS", () => {
  for (const address of [host, host.replace(".c-3", "-pooler.c-3")]) {
    const result = new Client({connectionString:voiceConnection(source.replace(host, address))});
    assert.equal(result.database, "aca_main");
    assert.equal(result.host, address);
    assert.ok(result.ssl && result.ssl.rejectUnauthorized !== false);
    assert.equal(result.user, "fixture");
  }
  const shared = {};
  const other = isolated("src/db/inboundVoice.js", {"./pool":shared}, {...env,RENDER_SERVICE_ID:"other"});
  assert.equal(other.inboundPool(), shared);
  assert.equal(new Client({connectionString:env.DATABASE_URL}).database, "neondb");
});

test("unknown endpoints, databases and connection overrides fail without leaking a URL", () => {
  for (const raw of [undefined,"bad",source.replace(host,"example.test"),source.replace("neondb","other"),
    source+"&database=other",source+"&host=other",source+"&options=bad"]) {
    assert.throws(() => voiceConnection(raw), { message:"INVALID_INBOUND_VOICE_DATABASE" });
  }
});

test("missing table reproduces 503, then the inbound pool handles lookup, grant, claim and profile together", async t => {
  const old = new PGlite(), db = new PGlite();
  t.after(async()=>{await old.close(); await db.close();});
  const shared = { query:(...args)=>old.query(...args) };
  const inbound = isolated("src/db/inboundVoice.js", {pg:{Pool:class {
    constructor(options) {
      assert.equal(new Client(options).database, "aca_main");
    }
    on() {}
    query(...args) { return db.query(...args); }
  }}},env);
  const resolver = require("../src/voice/tenantResolver");
  const gate = isolated("src/voice/twilioRouting.js", {
    "../db/inboundVoice":{...inbound,checkBinding:async()=>{}}
  },env);
  const body = {To:"+14165550101",CallSid:"CA"+"2".repeat(32),AccountSid:env.TWILIO_ACCOUNT_SID};
  const signature=twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN,env.TWILIO_VOICE_WEBHOOK_URL,body);
  async function post(route) {
    const res = {status(n){this.code=n;return this;},type(){return this;},send(value){this.body=value;return this;}};
    return route.voiceWebhook({body,headers:{"x-twilio-signature":signature}},res);
  }
  const before=await post(gate.createTwilioRouting({query:shared.query,
    resolve:resolver.createTenantResolver(shared),env}));
  assert.equal(before.code,503);
  assert.equal(before.body,"Call routing unavailable");
  await db.exec("CREATE TABLE master_tenants(id integer PRIMARY KEY,email text,preferred_lang text,region text); CREATE TABLE businesses(id integer PRIMARY KEY,name text)");
  for(const file of ["007_secure_voice_routing","008_voice_webhook_retries","019_pending_voice_enrollments",
    "020_voice_profile_compatibility","021_voice_owner_confirmation"]) {
    await db.exec(readFileSync(join(__dirname,"../migrations",file+".sql"),"utf8"));
  }
  const schema={cluster_id:"request_only",version:1,slot_definitions:{request:{type:"string"}},
    intents:[{intent:"request",required_slots:["request"],optional_slots:[],confirmation_slots:["request"]}],
    intake_profile:{required:["request"],optional:[],slotQuestions:{request:"What do you need?"}}};
  await db.exec(`INSERT INTO master_tenants VALUES(4,'owner@example.test','en-CA','CA');
    INSERT INTO businesses VALUES (4,'Example');
    INSERT INTO aca_pending_voice_enrollments VALUES ('Example','owner@example.test','+14165550101',now());
    INSERT INTO aca_voice_owner_confirmations VALUES ('+14165550101','Example','owner@example.test',now(),repeat('a',64),4);
    INSERT INTO tenant_phone_numbers VALUES ('+14165550101',4,false);
    INSERT INTO tenant_voice_profile (tenant_id,language_code,tts_provider,voice_id) VALUES(4,'en-CA','fixture','inbound');`);
  await db.query("INSERT INTO voice_workflow_definitions VALUES ('request_only',1,$1,true)",[JSON.stringify(schema)]);
  await db.exec("INSERT INTO tenant_workflow_configs VALUES (4,'request_only',1,true)");
  const route=gate.getRouting();
  assert.equal((await post(route)).code,403);
  await db.exec("UPDATE tenant_phone_numbers SET is_active=true");
  const after=await post(route);
  assert.equal(after.code,200);
  const start={callSid:body.CallSid,accountSid:body.AccountSid,streamSid:"MZ"+"3".repeat(32),
    customParameters:{routingToken:after.body.match(/name="routingToken" value="([^"]+)"/)[1]}};
  const context=await route.consumeStart(start);
  assert.equal(context.requestBusiness,"Example");
  assert.equal(await route.consumeStart(start),null);
  const loader=isolated("src/brain/utils/voiceProfileLoader.js",{
    "../../db/inboundVoice":inbound,
    "../../db/pool":{query:async()=>({rows:[{voice_id:"preview",lang_code:"en-CA"}],rowCount:1})}
  });
  const read=loader.getTenantVoiceProfile;
  assert.equal((await read(4,"en-CA")).voice_id,"preview");
  assert.equal((await read(4,"en-CA",context)).voice_id,"inbound");
  await assert.rejects(read(4,"en-CA",{...context}),/INVALID_VOICE_PROFILE_CONTEXT/);
  await assert.rejects(read(3,"en-CA",context),/INVALID_VOICE_PROFILE_CONTEXT/);
  assert.equal((await read(4,"en-CA")).voice_id,"preview");
  await db.exec("UPDATE tenant_phone_numbers SET is_active=false");
  assert.equal((await post(route)).code,403);
});
