"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {PGlite}=require("@electric-sql/pglite");
const twilio=require("twilio");
const {EventEmitter}=require("node:events");
const {createTenantResolver}=require("../src/voice/tenantResolver");
const {createTwilioRouting}=require("../src/voice/twilioRouting");
const {createPilot}=require("../src/voice/realtimePilot");
const {informationLine,remainingMs}=require("../src/voice/realtimeLine");
const phone="+14165550194";
const accountSid="AC"+"4".repeat(32),streamSid="MZ"+"a".repeat(32);
const env={TWILIO_ACCOUNT_SID:accountSid,TWILIO_AUTH_TOKEN:"fixture",
  TWILIO_VOICE_WEBHOOK_URL:"https://example.test/twilio/voice",TWILIO_STREAM_URL:"wss://example.test/ws/twilio-stream"};
const schema={cluster_id:"request_only",version:2,slot_definitions:{request:{type:"string"}},
  intents:[{intent:"request",required_slots:["request"],optional_slots:[],confirmation_slots:["request"]}],
  intake_profile:{required:["request"],optional:[],slotQuestions:{request:"How can I help?"}},
  realtime_line:{kind:"alphine_public_info",assistant_name:"Bella",demo:"industry_preview_v1",tenant_id:41,number:phone}};
async function setup(t) {
  const db=new PGlite();t.after(()=>db.close());
  await db.exec("CREATE TABLE master_tenants(id integer PRIMARY KEY,email text,preferred_lang text,region text); CREATE TABLE businesses(id integer PRIMARY KEY,name text)");
  for (const file of ["007_secure_voice_routing","008_voice_webhook_retries","019_pending_voice_enrollments",
    "020_voice_profile_compatibility","021_voice_owner_confirmation","022_realtime_admission"]) {
    await db.exec(readFileSync(join(__dirname,"../migrations",file+".sql"),"utf8"));
  }
  const query=(sql,args)=>db.query(sql,args);
  await db.exec(`INSERT INTO master_tenants VALUES(41,'owner@example.test','en-CA','CA'),(42,'other@example.test','en-CA','CA');
    INSERT INTO businesses VALUES (41,'Alphine AI');
    INSERT INTO aca_pending_voice_enrollments VALUES ('Alphine AI','owner@example.test','${phone}',now());
    INSERT INTO aca_voice_owner_confirmations VALUES ('${phone}','Alphine AI','owner@example.test',now(),repeat('a',64),41);
    INSERT INTO tenant_phone_numbers VALUES ('${phone}',41,true);
    INSERT INTO tenant_voice_profile (tenant_id,language_code,tts_provider,voice_id) VALUES
      (42,'en-CA','openai','echo'),(41,'fr-CA','openai','cedar');
    INSERT INTO aca_realtime_admission(tenant_id,phone_number,monthly_limit) VALUES (41,'${phone}',100);`);
  await query("INSERT INTO voice_workflow_definitions VALUES ('request_only',2,$1,true)",[JSON.stringify(schema)]);
  await db.exec("INSERT INTO tenant_workflow_configs VALUES(41,'request_only',2,true)");
  const resolve=createTenantResolver({query});
  const routing=createTwilioRouting({query,resolve,env});
  async function post(n,signed=true,to=phone) {
    const callSid="CA"+String(n).padStart(32,"0");
    const body={To:to,CallSid:callSid,AccountSid:accountSid};
    const signature=twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN,env.TWILIO_VOICE_WEBHOOK_URL,body);
    const res={status(code){this.code=code;return this;},type(){return this;},send(xml){this.xml=xml;return this;}};
    await routing.voiceWebhook({body,headers:{"x-twilio-signature":signed?signature:""}},res);
    const routingToken=res.xml.match(/name="routingToken" value="([^"]+)"/)?.[1];
    return {code:res.code,xml:res.xml,token:routingToken,start:{streamSid,accountSid,callSid,customParameters:{routingToken}}};
  }
  const state=async()=> (await query("SELECT admitted,active_call FROM aca_realtime_admission")).rows[0];
  return {db,query,post,state,routing,resolve};
}
function simulate(t,route) {
  const socket=new EventEmitter(),sent=[],ends=[],timers=[];
  socket.terminate=()=>{};socket.readyState=1;socket.bufferedAmount=0;
  socket.send=(data,cb)=>{sent.push(JSON.parse(data));cb();};
  let opens=0;
  const stream=createPilot({route,streamSid,phone:socket,open:()=>{opens++;return socket;},
    finish:code=>ends.push(code),schedule:(fn,ms)=>{timers.push({fn,ms});return {};}});
  t.after(stream.close);
  stream.accept({event:"media",media:{payload:"QUJD"}});
  assert.equal(opens,0);
  stream.accept({event:"dtmf",dtmf:{digit:"1"}});
  assert.equal(opens,1);
  const deliver=(type,message={})=>socket.emit("message",JSON.stringify({type,...message}));
  deliver("session.created");const session=sent[0].session;
  deliver("session.updated",{session});
  return {session,sent,ends,timers,deliver,accept:stream.accept};
}

test("public line with database-backed admission and simulated OpenAI",async t=>{
  const {db,query,post,routing,state,resolve}=await setup(t);
  let ctx;
  await t.test("inactive policy, unsigned request and route without a lease cannot start a call",async()=>{
    assert.match((await post(1)).xml,/Reject/);
    await db.exec("UPDATE aca_realtime_admission SET enabled=true");
    assert.equal((await post(1,false)).code,403);
    assert.equal((await state()).admitted,0);
    const context=await resolve({calledNumber:phone,callSid:"CA"+"1".repeat(32),accountSid});
    assert.throws(()=>informationLine({...context}));
    assert.throws(()=>remainingMs(context));
  });
  await t.test("two arrivals, one grant, no second charge for retry, one atomic claim",async()=>{
    const calls=await Promise.all([post(2),post(3)]);
    assert.equal(calls.filter(x=>x.token).length,1);
    const first=calls.find(x=>x.token);
    assert.equal(first.code,200);
    assert.match(first.xml,/OpenAI will process your voice/);assert.match(first.xml,/press one/);
    assert.doesNotMatch(first.xml,/This test|<Pause|<Record/);
    assert.ok(first.xml.indexOf("<Say>")<first.xml.indexOf("<Connect>"));
    assert.equal((await post(Number(first.start.callSid.slice(2)))).token,first.token);
    assert.equal((await state()).admitted,1);
    ctx=await routing.consumeStart(first.start);assert.ok(ctx);
    assert.equal(await routing.consumeStart(first.start),null);
    assert.match((await post(4)).xml,/Reject/);
  });
  await t.test("public information, approved contact path, no tools and an absolute deadline",async()=>{
    const {session,sent,ends,timers}=simulate(t,ctx);
    assert.equal(session.audio.output.voice,"marin");
    assert.deepEqual(session.tools,[]);
    assert.match(session.instructions,/under development/);
    assert.match(session.instructions,/alphineai.com\/contact/);
    assert.doesNotMatch(session.instructions,/practice call|AI voice test/);
    assert.match(sent[1].response.instructions,/Alphine AI.*Bella, your AI receptionist/);
    assert.ok(timers[0].ms>155000 && timers[0].ms<=176000);
    timers[1].fn();timers[2].fn();
    assert.match(sent.at(-1).response.instructions,/Thanks for calling Alphine AI/);
    assert.doesNotMatch(sent.at(-1).response.instructions,/test/);
    timers[0].fn();assert.deepEqual(ends,[1000]);
  });
  await t.test("industry preview is scoped to Bella’s verified information session",()=>{
    const {session,sent}=simulate(t,ctx);
    assert.match(session.instructions,/Offer the demo once/);
    assert.match(session.instructions,/Reuse the business type/);
    assert.match(session.instructions,/fictional details/);
    assert.match(session.instructions,/dental office.*repair shop.*hotel/i);
    assert.match(session.instructions,/nothing was submitted/);
    assert.match(session.instructions,/Never collect personal, health, financial or contact details/);
    assert.match(session.instructions,/Leave immediately on request/);
    assert.equal(session.tool_choice,"none");
    assert.equal(session.audio.output.voice,"marin");
    assert.match(sent[1].response.instructions,/Bella, your AI receptionist.*How can I help you today/);
    assert.doesNotMatch(sent[1].response.instructions,/dental|demo|hotel/);
  });
  await t.test("a resort question gets room for a full answer beyond the old 6.8 second cutoff",sub=>{
    const logs=require("./helpers/isolated.cjs").capture(sub);
    const {session,sent,ends,deliver,accept}=simulate(sub,ctx);
    assert.equal(session.max_output_tokens,768);
    assert.match(session.instructions,/resort/i);
    assert.match(session.instructions,/complete thought/i);
    const speak=(id,bytes)=>{
      deliver("response.created",{response:{id}});
      for(let n=0;n<bytes;n+=8000)deliver("response.output_audio.delta",{
        response_id:id,item_id:id+"-item",content_index:0,
        delta:Buffer.alloc(Math.min(8000,bytes-n),42).toString("base64")});
      deliver("response.done",{response:{id,status:"completed"}});
      accept(sent.at(-1));
    };
    speak("hello",40000);
    const start=sent.length;
    deliver("input_audio_buffer.speech_started");
    deliver("input_audio_buffer.speech_stopped");
    speak("resort",102400);
    const media=sent.slice(start).filter(e=>e.event==="media");
    assert.equal(media.reduce((n,e)=>n+Buffer.from(e.media.payload,"base64").length,0),102400);
    assert.equal(sent.some(e=>e.event==="clear"),false);
    assert.equal(sent.filter(e=>e.type==="response.create").length,1);
    assert.equal(logs.filter(l=>l.args[0]?.event==="RT_REPLY_PLAYED").length,2);
    assert.deepEqual(ends,[]);
  });
  await t.test("100-call boundary, no reopening from replay, Toronto month reset",async()=>{
    await routing.release(ctx);
    assert.equal((await state()).active_call,null);
    assert.equal((await post(Number(ctx.callSid.slice(2)))).token,undefined);
    assert.equal((await state()).admitted,1);
    await db.exec("UPDATE aca_realtime_admission SET admitted=99");
    const last=await post(5);
    assert.ok(last.token);assert.equal((await state()).admitted,100);
    const current=await routing.consumeStart(last.start);
    await routing.release(current);
    assert.match((await post(6)).xml,/Reject/);
    await db.exec("UPDATE aca_realtime_admission SET usage_month=usage_month-interval '1 month'");
    const next=await post(7);assert.ok(next.token);
    assert.equal((await state()).admitted,1);
    await routing.release(await routing.consumeStart(next.start));
  });
  await t.test("profile voice is isolated by tenant and language, rejected if unavailable",async()=>{
    await db.exec("INSERT INTO tenant_voice_profile(tenant_id,language_code,tts_provider,voice_id) VALUES(41,'en-CA','openai','sage')");
    const chosen=await routing.consumeStart((await post(8)).start);
    assert.equal(simulate(t,chosen).session.audio.output.voice,"sage");
    await routing.release(chosen);
    await db.exec("UPDATE tenant_voice_profile SET voice_id='not-a-voice' WHERE tenant_id=41 AND language_code='en-CA'");
    assert.equal((await post(9)).code,503);
    await db.exec("UPDATE tenant_voice_profile SET voice_id='marin' WHERE tenant_id=41 AND language_code='en-CA'");
  });
  await t.test("expired leases recover and stale cleanup cannot clear a new call",async()=>{
    const old=await routing.consumeStart((await post(10)).start);
    await db.exec("UPDATE aca_realtime_admission SET active_until=now()-interval '1 second'");
    const newer=await post(11);assert.ok(newer.token);
    await routing.release(old);assert.equal((await state()).active_call,newer.start.callSid);
    await db.exec("UPDATE aca_realtime_admission SET enabled=false");
    assert.equal(await routing.consumeStart(newer.start),null);
  });
  await t.test("an unnamed assistant still gets native Marin with no synthetic persona",async()=>{
    const noName={...schema,realtime_line:{...schema.realtime_line,assistant_name:undefined,demo:undefined}};
    await query("UPDATE voice_workflow_definitions SET schema_json=$1",[JSON.stringify(noName)]);
    await db.exec("UPDATE aca_realtime_admission SET enabled=true, active_until=NULL,active_call=NULL");
    const unnamed=await routing.consumeStart((await post(13)).start);
    const {session,sent}=simulate(t,unnamed);
    assert.equal(session.audio.output.voice,"marin");
    assert.doesNotMatch(JSON.stringify(sent),/Bella|fictional phone demonstration/);
    await routing.release(unnamed);
  });
  await t.test("incorrect tenant, wrong number, missing line marker or pilot overlap fails closed",async()=>{
    for (const changed of [{...schema,realtime_line:{...schema.realtime_line,tenant_id:42}},
        {...schema,realtime_line:{...schema.realtime_line,number:"+14165550111"}},
        {...schema,realtime_line:{...schema.realtime_line,demo:"unapproved"}},
        {...schema,realtime_line:undefined},{...schema,realtime_pilot:{}}]) {
      await query("UPDATE voice_workflow_definitions SET schema_json=$1",[JSON.stringify(changed)]);
      assert.equal((await post(12)).code,503);
    }
  });
});

for (const preview of [false,true]) test("signed public voice webhook through physical loopback sockets with lease release on hangup"+(preview?" (keypad preview)":""), {timeout:20000},async t=>{
  const {once}=require("node:events");
  const WebSocket=require("ws");
  const {isolated}=require("./helpers/isolated.cjs");
  const {createVoiceServer}=require("../voice-only");
  const {db,routing,state}=await setup(t);
  await db.exec("UPDATE aca_realtime_admission SET enabled=true");
  if (preview) {
    await db.exec(readFileSync(join(__dirname,"../migrations/024_demo_preview_slot.sql"),"utf8"));
    await db.query(`INSERT INTO aca_demo_previews(phone_number,tenant_id,digest,expires_at,display_name,public_profile)
      VALUES ($1,41,$2,now()+interval '10 minutes','Example Shop','{"industry":"shop","services":"Repairs"}')`,
      [phone,require("node:crypto").createHash("sha256").update("23456789").digest("hex")]);
  }
  const controller=isolated("src/voice/sessionController.js",{"./workflowExtractor":{},"./workflowReplyComposer":{}});
  const model=new EventEmitter();
  const requests=[];
  model.readyState=1;model.bufferedAmount=0;model.terminate=()=>{model.readyState=3;};
  model.send=(s,cb)=>{requests.push(JSON.parse(s));cb();};
  const providerReady=new EventEmitter();
  const route=isolated("src/routes/twilio.js",{
    dotenv:{config(){}}, "../../retriever":{}, "../../tts":{}, "../voice/sessionController":controller,
    "../voice/twilioRouting":{getRouting:()=>routing}, "../brain/utils/sttGoogle":{}, "../brain/utils/voiceProfileLoader":{},
    "../voice/realtimePilot":{pilotEnabled:()=>false,createPilot:opts=>createPilot({...opts,previewQuery:(sql,args)=>db.query(sql,args),open:()=>{providerReady.emit("open");return model;}})}
  });
  const server=createVoiceServer(route);server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>server.close());
  const host="127.0.0.1:"+server.address().port,callSid="CA"+"b".repeat(32);
  const body={AccountSid:accountSid,CallSid:callSid,To:phone};
  const res=await fetch("http://"+host+"/twilio/voice",{method:"POST",headers:{
    "x-twilio-signature":twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN,env.TWILIO_VOICE_WEBHOOK_URL,body)},
    body:new URLSearchParams(body)});
  assert.equal(res.status,200);const xml=await res.text();
  assert.match(xml,/OpenAI/);assert.doesNotMatch(xml,/This test/);
  assert.equal(xml.includes("press two"),preview);
  const routingToken=xml.match(/name="routingToken" value="([^"]+)"/)[1];
  const ws=new WebSocket("ws://"+host+"/ws/twilio-stream");
  t.after(()=>ws.terminate());await once(ws,"open");
  const ready=once(providerReady,"open");
  const send=e=>ws.send(JSON.stringify({...e,streamSid}));
  const cue=preview?once(ws,"message"):null;
  send({event:"start",start:{streamSid,callSid,accountSid,customParameters:{routingToken}}});
  send({event:"media",media:{payload:"QUJD"}});
  if (preview) {
    const {readyCue,entryCue}=require("../src/voice/demoPreview");
    assert.equal(JSON.parse((await cue)[0]).media.payload,readyCue);
    assert.notEqual(readyCue,entryCue);
    const next=once(ws,"message");
    send({event:"dtmf",dtmf:{digit:"2"}});
    assert.equal(JSON.parse((await next)[0]).media.payload,entryCue);
    for(const digit of "23456789")send({event:"dtmf",dtmf:{digit}});
    assert.equal(requests.length,0);
  }
  send({event:"dtmf",dtmf:{digit:"1"}});
  await ready;
  const deliver=(type,details={})=>model.emit("message",JSON.stringify({type,...details}));
  deliver("session.created");
  assert.equal(requests[0].session.audio.output.voice,"marin");
  deliver("session.updated",{session:requests[0].session});
  assert.equal(requests.length,2);assert.match(requests[1].response.instructions,preview?/test preview.*Example Shop/:/Bella/);
  const media=once(ws,"message");
  deliver("response.created",{response:{id:"first"}});
  deliver("response.output_audio.delta",{response_id:"first",item_id:"one",content_index:0,delta:Buffer.alloc(160,17).toString("base64")});
  assert.equal(JSON.parse((await media)[0]).event,"media");
  const end=once(ws,"close");send({event:"stop"});await end;
  assert.equal(model.readyState,3);
  assert.deepEqual(await state(),{admitted:1,active_call:null});
});

test("startup checks line privileges after one transient connection failure",async t=>{
  const {isolated,capture}=require("./helpers/isolated.cjs");
  const logs=capture(t);
  t.mock.method(console,"info",(...args)=>logs.push({level:"info",args}));
  const {db}=await setup(t);
  let tries=0;
  const inbound=isolated("src/db/inboundVoice.js",{pg:{Pool:class{
    on(){}
    async query(sql) {
      if(++tries===1)throw Error("fixture");
      return db.query(sql.replace("current_database() = 'aca_main'","true"));
    }
  }}},{RENDER_SERVICE_ID:"srv-d3rfh8umcj7s73cj28c0",
    DATABASE_URL:"postgresql://fixture:fixture@ep-jolly-band-ahoe2j5p.c-3.us-east-1.aws.neon.tech/neondb"});
  await inbound.checkBinding();
  assert.equal(tries,2);
  assert.match(JSON.stringify(logs),/REALTIME_ADMISSION_READY/);
  assert.doesNotMatch(JSON.stringify(logs),/INBOUND_VOICE_SCHEMA_UNAVAILABLE/);
});

test("one-use keypad preview on an admitted demo stream",async t=>{
  const {db,query,post,routing,state}=await setup(t);
  const {claimPreview}=require("../src/voice/demoPreview");
  const {createHash}=require("node:crypto");
  await db.exec(readFileSync(join(__dirname,"../migrations/024_demo_preview_slot.sql"),"utf8"));
  await db.exec("UPDATE aca_realtime_admission SET enabled=true");
  const route=await routing.consumeStart((await post(60)).start);
  const digits="10293041";
  async function issue(industry="bakery") {
    await db.exec("DELETE FROM aca_demo_previews");
    await query(`INSERT INTO aca_demo_previews
      (phone_number,tenant_id,digest,expires_at,display_name,public_profile)
      VALUES($1,41,$2,now()+interval '10 minutes','Example Shop',$3)`,
      [phone,createHash("sha256").update(digits).digest("hex"),JSON.stringify({industry,services:"Test service"})]);
  }
  function call(previewQuery=query) {
    const sent=[],ends=[],timers=[],socket=new EventEmitter();
    let opens=0;
    socket.readyState=1; socket.bufferedAmount=0; socket.terminate=()=>{};
    socket.send=(data,cb)=>{sent.push(JSON.parse(data));cb();};
    const stream=createPilot({route,streamSid,phone:socket,previewQuery,open(){opens++;return socket;},
      schedule(fn,ms){timers.push({fn,ms});return {};},finish(code){ends.push(code);}});
    t.after(stream.close);
    return {...stream,sent,ends,timers,opens:()=>opens,
      dial(keys){for(const digit of keys)stream.accept({event:"dtmf",dtmf:{digit}});},
      handshake(){
        socket.emit("message",JSON.stringify({type:"session.created"}));
        socket.emit("message",JSON.stringify({type:"session.updated",session:sent[0].session}));
      }};
  }
  const settle=async()=>{await query("SELECT 1");await new Promise(r=>setImmediate(r));};
  await issue();
  await t.test("ordinary consent never queries a slot and cannot switch mid-call",()=>{
    let reads=0;
    const c=call(()=>{reads++;});
    c.dial("1*"+digits+"1");c.handshake();
    assert.equal(c.opens(),1);assert.equal(reads,0);
    assert.match(c.sent[1].response.instructions,/Alphine AI/);
    assert.doesNotMatch(JSON.stringify(c.sent),/Example Shop|Test service/);
  });
  await t.test("separate consent after the eighth digit, single provider, no buffered audio or keypad data",async()=>{
    const c=call();c.dial("*"+digits);
    c.accept({event:"media",media:{payload:"QUJD"}});
    assert.equal(c.opens(),0);
    c.dial("11");await settle();assert.equal(c.opens(),1);
    c.handshake();
    assert.equal(c.sent.length,2);
    assert.deepEqual(c.sent[0].session.tools,[]);
    assert.match(c.sent[0].session.instructions,/Test service/);
    assert.match(c.sent[1].response.instructions,/test preview.*Example Shop/);
    assert.doesNotMatch(JSON.stringify(c.sent),/QUJD|10293041|Alphine AI/);
    assert.equal(c.timers[0].ms<=176000,true);
    assert.equal(route.requestBusiness,"Alphine AI");
  });
  async function deny(keys="*"+digits+"1",read=query) {
    const c=call(read);c.dial(keys);await settle();
    assert.equal(c.opens(),0);assert.deepEqual(c.ends,[1000]);
  }
  await t.test("replay and incorrect consent are closed",async()=>{
    await deny();await issue();await deny("*"+digits+"2");await deny("*12#");
    const c=call();c.dial("*"+digits);c.timers.at(-1).fn();c.dial("1");
    assert.equal(c.opens(),0);assert.deepEqual(c.ends,[1000]);
  });
  await t.test("wrong digits exhaust the slot without exposing facts",async()=>{
    await issue();
    for(let i=0;i<3;i++)await deny("*999999991");
    await deny();
    assert.equal((await query("SELECT attempts_left FROM aca_demo_previews")).rows[0].attempts_left,0);
  });
  await t.test("expired slot, stale lease, invalid facts and unavailable storage fail closed",async()=>{
    await issue();
    await db.exec("UPDATE aca_demo_previews SET issued_at=now()-interval '2 minutes',expires_at=now()-interval '1 minute'");
    await deny();
    await issue();await db.exec("UPDATE aca_realtime_admission SET active_call='another'");await deny();
    await query("UPDATE aca_realtime_admission SET active_call=$1",[route.callSid]);
    await db.exec(`UPDATE aca_demo_previews SET public_profile='{"customer_id":"private"}'`);await deny();
    await deny(undefined,async()=>{throw Error("no storage");});
  });
  await t.test("a disconnect during lookup cannot open a provider",async()=>{
    await issue();const c=call();c.dial("*"+digits+"1");c.close();await settle();
    assert.equal(c.opens(),0);
  });
  await t.test("only one atomic redemption, no new lease or customer route",async()=>{
    await issue();
    const results=await Promise.all([claimPreview(route,digits,query),claimPreview(route,digits,query)]);
    assert.equal(results.filter(Boolean).length,1);
    assert.deepEqual(await state(),{admitted:1,active_call:route.callSid});
    assert.equal((await query("SELECT * FROM tenant_phone_numbers")).rows.length,1);
    await assert.rejects(()=>claimPreview({...route},digits,query));
  });
});

test("preview menu accepts a correction after 1, preserves demo and waits for final consent",async t=>{
  const {db,query,post,routing}=await setup(t);
  await db.exec("UPDATE aca_realtime_admission SET enabled=true");
  await db.exec(readFileSync(join(__dirname,"../migrations/024_demo_preview_slot.sql"),"utf8"));
  await db.query(`INSERT INTO aca_demo_previews(phone_number,tenant_id,digest,expires_at,display_name,public_profile)
    VALUES ($1,41,$2,now()+interval '10 minutes','Sample Shop','{"industry":"retail","services":"Repairs"}')`,
    [phone,require("node:crypto").createHash("sha256").update("11111222").digest("hex")]);
  const first=await post(80);
  assert.match(first.xml,/press two.*second beep.*eight digits.*one to agree/);
  const route=await routing.consumeStart(first.start);
  function simulateMenu() {
    let opens=0;
    const timers=[],sent=[],ends=[];
    const phone={readyState:1,bufferedAmount:0,send(s,cb){sent.push(JSON.parse(s));cb();}};
    const c=createPilot({route,streamSid,phone,previewQuery:query,open(){opens++;return new EventEmitter();},
      finish(code){ends.push(code);},schedule(fn,ms){timers.push({fn,ms});return {};}});
    t.after(c.close);
    return {dial(s){for(const digit of s)c.accept({event:"dtmf",dtmf:{digit}});},sent,timers,ends,opens:()=>opens};
  }
  for(const key of ["*","2"]) {
    const c=simulateMenu();c.dial("1"+key+"11111222");
    assert.equal(c.sent.length,2);
    c.timers.find(x=>x.ms===3000).fn();
    assert.equal(c.opens(),0);
    assert.equal(c.timers.at(-1).ms,45000);
    c.timers.at(-1).fn();assert.deepEqual(c.ends,[1000]);assert.equal(c.opens(),0);
  }
  const ordinary=simulateMenu();ordinary.dial("1");ordinary.timers.at(-1).fn();
  assert.equal(ordinary.opens(),1);assert.equal(ordinary.sent.length,1);
  const testCall=simulateMenu();testCall.dial("1211111222");
  assert.equal(testCall.opens(),0);testCall.dial("1");
  await query("SELECT 1");await new Promise(r=>setImmediate(r));
  assert.equal(testCall.opens(),1);
  await routing.release(route);
  assert.doesNotMatch((await post(81)).xml,/press two/);
});

test("verified additional number uses its own destination and one shared lease, without the demo", async t=>{
  const {db,query,post,routing,state}=await setup(t);
  const other="+14165550195";
  await db.exec(readFileSync(join(__dirname,"../migrations/025_verified_additional_voice_lines.sql"),"utf8"));
  await db.exec(`UPDATE aca_realtime_admission SET enabled=true;
    INSERT INTO tenant_phone_numbers VALUES ('${other}',41,true)`);
  const incoming=n=>post(n,true,other);
  assert.equal((await incoming(1)).code,403);
  await db.exec(`INSERT INTO aca_voice_additional_lines
    VALUES ('${other}',41,'${phone}',repeat('a',64),repeat('b',64),now(),false)`);
  assert.equal((await incoming(2)).code,403);
  await db.exec("UPDATE aca_voice_additional_lines SET enabled=true,tenant_id=42");
  assert.equal((await incoming(3)).code,403);
  await db.exec("UPDATE aca_voice_additional_lines SET tenant_id=41");
  assert.equal((await post(4,false,other)).code,403);
  const first=await incoming(5);
  assert.match(first.xml,/OpenAI/);assert.doesNotMatch(first.xml,/demo|press two/i);
  assert.ok(first.token);assert.equal((await incoming(5)).token,first.token);
  assert.match((await post(6)).xml,/Reject/);
  const route=await routing.consumeStart(first.start);
  assert.equal(route.calledNumber,other);
  assert.equal(route.admissionNumber,phone);
  assert.equal(route.schema.realtime_line.demo,undefined);
  const pilot=simulate(t,route);
  assert.equal(pilot.session.audio.output.voice,"marin");
  assert.ok(remainingMs(route)<=180000);
  assert.equal((await state()).admitted,1);
  await routing.release(route);
  const primary=await post(7);
  assert.ok(primary.token);assert.match((await incoming(8)).xml,/Reject/);
  const original=await routing.consumeStart(primary.start);
  assert.equal(original.schema.realtime_line.demo,"industry_preview_v1");
  await routing.release(original);
  const pending=await incoming(9);
  await db.exec("UPDATE aca_voice_additional_lines SET enabled=false");
  assert.equal(await routing.consumeStart(pending.start),null);
  await db.exec("UPDATE aca_voice_additional_lines SET enabled=true;UPDATE aca_realtime_admission SET active_call=NULL,active_until=NULL,admitted=100");
  assert.match((await incoming(10)).xml,/Reject/);
  assert.match((await post(11)).xml,/Reject/);
});
