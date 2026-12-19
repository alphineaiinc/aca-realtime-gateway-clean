"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {EventEmitter}=require("node:events");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {PGlite}=require("@electric-sql/pglite");
const twilio=require("twilio");
const {createTenantResolver}=require("../src/voice/tenantResolver");
const {createTwilioRouting}=require("../src/voice/twilioRouting");
const {createPilot}=require("../src/voice/realtimePilot");
const {informationLine}=require("../src/voice/realtimeLine");
const {profileFor,localePattern}=require("../src/voice/businessReception");
const {prepareCustomer,prepareRequestPilot}=require("../scripts/prepare-request-pilot.cjs");
const {capture,isolated}=require("./helpers/isolated.cjs");
const read=p=>readFileSync(join(__dirname,"..",p),"utf8");
const accountSid="AC"+"5".repeat(32),streamSid="MZ"+"6".repeat(32);
const env={TWILIO_ACCOUNT_SID:accountSid,TWILIO_AUTH_TOKEN:"fixture",
  TWILIO_VOICE_WEBHOOK_URL:"https://example.test/twilio/voice",TWILIO_STREAM_URL:"wss://example.test/ws/twilio-stream"};
const resort={phone:"+14165550115",locale:"en-CA",region:"CA",receipt:"1".repeat(64),monthlyLimit:1,
  profile:{assistant:"Kai",industry:"Resort",services:"Canoe hire",hours:"9 to 6",website:"https://pine.example/visit"}};
const cafe={phone:"+15145550116",locale:"fr-CA",region:"CA",receipt:"2".repeat(64),monthlyLimit:5,
  voice:"cedar",profile:{assistant:"Ana",services:"Viennoiseries",tone:"friendly"}};
const other={phone:"+14165550117",locale:"en-CA",region:"CA",receipt:"3".repeat(64)};
function simulate(t,route) {
  const model=new EventEmitter(),sent=[],ends=[],timers=[];
  model.readyState=1;model.bufferedAmount=0;model.terminate=()=>{};
  model.send=(s,cb)=>{sent.push(JSON.parse(s));cb();};
  let opens=0;
  const stream=createPilot({route,streamSid,phone:model,open:()=>{opens++;return model;},
    finish:code=>ends.push(code),schedule:(fn,ms)=>{timers.push({fn,ms});return {};}});
  t.after(stream.close);
  stream.accept({event:"media",media:{payload:"QUJD"}});
  assert.equal(opens,0);
  stream.accept({event:"dtmf",dtmf:{digit:"1"}});assert.equal(opens,1);
  model.emit("message",JSON.stringify({type:"session.created"}));
  const session=sent[0].session;
  model.emit("message",JSON.stringify({type:"session.updated",session}));
  assert.ok(timers[0].ms>150000 && timers[0].ms<=176000);
  timers[2].fn();
  return {session,sent,ends};
}
test("every dashboard locale uses the same registration format, independent of market enablement",()=>{
  const locales=[...read("public/dashboard/voice.html").matchAll(/option value="([a-z]{2,3}-[A-Z]{2})"/g)].map(m=>m[1]);
  assert.ok(locales.length>=55);
  for(const loc of [...locales,"en-NG","pcm-NG"])assert.match(loc,localePattern);
  assert.equal(prepareRequestPilot,prepareCustomer);
  for(const facts of [{tenantId:2},{tools:[]},{prompt:"hi"},{voice:"sage"},{demo:true},{notice:"skip"},
    {website:"http://invalid"},{assistant:"hello\nworld"},{hours:"<Say>bad</Say>"}]) assert.throws(()=>profileFor(facts));
});
test("verified businesses share one Realtime definition and independent line state",async t=>{
  const logs=capture(t),db=new PGlite();t.after(()=>db.close());
  const query=(sql,params)=>db.query(sql,params);
  await db.exec(`CREATE TABLE master_tenants(id serial PRIMARY KEY,email text,preferred_lang text,region text,api_key text,jwt_secret text);
    CREATE TABLE businesses(id serial PRIMARY KEY,name text,email text)`);
  for(const name of ["007_secure_voice_routing","008_voice_webhook_retries","019_pending_voice_enrollments",
    "020_voice_profile_compatibility","021_voice_owner_confirmation","022_realtime_admission","023_shared_realtime"])
    await db.exec(read("migrations/"+name+".sql"));
  const resolve=createTenantResolver({query}),routing=createTwilioRouting({query,resolve,env});
  async function register(params,name) {
    const email=params.receipt[0]+"@example.test";
    await query("INSERT INTO aca_pending_voice_enrollments VALUES($1,$2,$3,now())",[name,email,params.phone]);
    await query("INSERT INTO aca_voice_owner_confirmations VALUES($1,$2,$3,now(),$4,NULL)",[params.phone,name,email,params.receipt]);
    return prepareCustomer(db,params);
  }
  let seq=0;
  async function post(a) {
    const body={AccountSid:accountSid,To:a.phone,CallSid:"CA"+String(++seq).padStart(32,"0")};
    const res={status(n){this.code=n;return this;},type(){return this;},send(xml){this.xml=xml;return this;}};
    const signature=twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN,env.TWILIO_VOICE_WEBHOOK_URL,body);
    await routing.voiceWebhook({body,headers:{"x-twilio-signature":signature}},res);
    const routingToken=res.xml.match(/name="routingToken" value="([^"]+)"/)?.[1];
    return {...res,start:{streamSid,accountSid,callSid:body.CallSid,customParameters:{routingToken}}};
  }
  const resolvePhone=a=>resolve({calledNumber:a.phone});
  await t.test("owner proof, inactive setup and no implicit usage grant",async()=>{
    await assert.rejects(prepareCustomer(db,resort));
    await assert.rejects(prepareCustomer(db,{...resort,voice:"unsupported"}));
    const first=await register(resort,"Pine Lake");
    assert.deepEqual(first,{tenantId:1,active:false,workflowVersion:3});
    await assert.rejects(prepareCustomer(db,resort));
    await register(cafe,"Café du Port");
    await register(other,"Green Repair");
    await register({...other,phone:"+919000000001",locale:"hi-IN",region:"IN",receipt:"4".repeat(64)},"कमल होटल");
    await register({...other,phone:"+2348000000001",locale:"en-NG",region:"NG",receipt:"5".repeat(64)},"Lagos Lodge");
    assert.equal((await resolvePhone(resort)).reason,"INACTIVE_NUMBER");
    assert.equal((await query("SELECT * FROM voice_workflow_definitions")).rows.length,1);
    assert.equal((await query("SELECT * FROM aca_realtime_admission WHERE enabled")).rows.length,0);
    assert.equal((await query("SELECT * FROM aca_realtime_admission")).rows.length,2);
    assert.equal((await query("SELECT * FROM aca_realtime_markets")).rows.length,0);
  });
  await t.test("unauthorized markets and missing allowances cannot start paid sessions",async()=>{
    await db.exec("UPDATE tenant_phone_numbers SET is_active=true; UPDATE tenant_workflow_configs SET is_active=true");
    assert.equal((await post(resort)).code,403);
    await db.exec(`INSERT INTO aca_realtime_markets VALUES
      ('CA','en-CA','en-US','AI assistant. OpenAI processes your voice. Press one to agree.','fixture',true),
      ('CA','fr-CA','fr-CA','Assistant IA. OpenAI traite votre voix. Appuyez sur un pour accepter.','fixture',true)`);
    assert.match((await post(other)).xml,/Reject/);
    assert.match((await post(resort)).xml,/Reject/);
    assert.equal((await post({phone:"+919000000001"})).code,403);
    assert.equal((await post({phone:"+2348000000001"})).code,403);
    await db.exec("UPDATE aca_realtime_admission SET enabled=true");
  });
  await t.test("simultaneous English and French calls isolate profiles, identities, notices and quotas",async()=>{
    const [a,b]=await Promise.all([post(resort),post(cafe)]);
    assert.match(a.xml,/language="en-US".*Press one/);
    assert.match(b.xml,/language="fr-CA".*Appuyez/);
    assert.doesNotMatch(a.xml+b.xml,/Alphine|Bella|Record/);
    assert.match((await post(cafe)).xml,/Reject/);
    const ra=await routing.consumeStart(a.start),rb=await routing.consumeStart(b.start);
    assert.ok(informationLine(ra)&&informationLine(rb));assert.throws(()=>informationLine({...ra}));
    assert.equal(await routing.consumeStart(a.start),null);
    const x=simulate(t,ra),y=simulate(t,rb);
    for(const {sent,session} of [x,y]){
      assert.equal(session.max_output_tokens,768);
      assert.equal(session.audio.input.turn_detection.type,"semantic_vad");
      assert.equal(session.audio.input.turn_detection.interrupt_response,true);
      assert.deepEqual(session.tools,[]);
      assert.equal(session.tool_choice,"none");
      assert.equal(sent.at(-1).response.metadata.phase,"closing");
      assert.doesNotMatch(JSON.stringify(sent),/Bella|Alphine|example.test|\+14|\+15|industry_preview/);
    }
    assert.equal(x.session.audio.output.voice,"marin");assert.equal(y.session.audio.output.voice,"cedar");
    assert.match(x.session.instructions,/Canoe hire/);assert.match(x.sent[1].response.instructions,/Kai/);
    assert.match(y.session.instructions,/Viennoiseries/);assert.match(y.sent.at(-1).response.instructions,/fr-CA/);
    assert.doesNotMatch(JSON.stringify(x.sent),/Ana|Café|Viennoiseries/);
    assert.doesNotMatch(JSON.stringify(y.sent),/Pine Lake|Kai|Canoe/);
    await routing.release(ra);await routing.release(rb);
    assert.match((await post(resort)).xml,/Reject/);
    assert.deepEqual((await query("SELECT admitted FROM aca_realtime_admission ORDER BY tenant_id")).rows,[{admitted:1},{admitted:1}]);
  });
  await t.test("one business without a custom voice shares no names or contact path",async()=>{
    await db.exec("INSERT INTO aca_realtime_admission(tenant_id,phone_number,monthly_limit,enabled) SELECT tenant_id,phone_number,2,true FROM tenant_phone_numbers WHERE tenant_id=3");
    const c=await post(other);
    const third=await routing.consumeStart(c.start);
    const {session,sent}=simulate(t,third);
    assert.equal(session.audio.output.voice,"marin");
    assert.match(session.instructions,/Green Repair/);
    assert.doesNotMatch(JSON.stringify(sent),/Pine Lake|Kai|Canoe|Café|Bella|Alphine|pine.example/);
    await routing.release(third);
  });
  await t.test("market withdrawal between webhook and stream blocks audio",async()=>{
    const b=await post(cafe);assert.ok(b.start.customParameters.routingToken);
    await db.exec("UPDATE aca_realtime_markets SET enabled=false WHERE language_code='fr-CA'");
    assert.equal(await routing.consumeStart(b.start),null);
    assert.equal((await resolvePhone(resort)).ok,true);
  });
  await t.test("foreign profiles, stale ownership, and incompatible voices never fall back",async()=>{
    await db.exec("UPDATE aca_realtime_businesses SET tenant_id=3 WHERE tenant_id=1");
    assert.equal((await resolvePhone(resort)).ok,false);
    await db.exec("UPDATE master_tenants SET email='different@example.test' WHERE id=1");
    assert.equal((await resolvePhone(resort)).reason,"UNVERIFIED_REQUEST_BUSINESS");
    await db.exec("INSERT INTO tenant_voice_profile(tenant_id,language_code,tts_provider,voice_id) VALUES(3,'en-CA','elevenlabs','other')");
    assert.equal((await resolvePhone(other)).reason,"INCOMPATIBLE_VOICE_PROFILE");
    await db.exec("UPDATE voice_workflow_definitions SET schema_json=schema_json - 'realtime_line'");
    assert.equal((await resolvePhone(other)).reason,"INVALID_WORKFLOW_SCHEMA");
    assert.doesNotMatch(JSON.stringify(logs),/Pine Lake|Café|Canoe hire|Viennoiseries|example.test/);
  });
  await t.test("startup sees shared readiness using the real schema",async()=>{
    t.mock.method(console,"info",event=>logs.push(event));
    const inbound=isolated("src/db/inboundVoice.js",{pg:{Pool:class{
      on(){} query(sql){return db.query(sql.replace("current_database() = 'aca_main'","true"));}
    }}},{RENDER_SERVICE_ID:"srv-d3rfh8umcj7s73cj28c0",DATABASE_URL:"postgresql://fixture:fixture@ep-jolly-band-ahoe2j5p.c-3.us-east-1.aws.neon.tech/aca_main"});
    await inbound.checkBinding(false);
    assert.match(JSON.stringify(logs),/SHARED_RECEPTION_READY/);
  });
});
