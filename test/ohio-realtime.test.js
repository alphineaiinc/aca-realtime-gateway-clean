"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
const {EventEmitter,once}=require("node:events");
const WebSocket=require("ws");
const twilio=require("twilio");
const {isolated,capture}=require("./helpers/isolated.cjs");
const {createVoiceServer}=require("../voice-only");
const {createTenantResolver}=require("../src/voice/tenantResolver");
const {createTwilioRouting}=require("../src/voice/twilioRouting");
const {pilotEnabled,createPilot,NOTICE}=require("../src/voice/realtimePilot");
const line="+14165550105",streamSid="MZ"+"a".repeat(32),callSid="CA"+"b".repeat(32),accountSid="AC"+"c".repeat(32);
const marker=()=>({tenant_id:4,line,start_ms:Date.now()-1000,end_ms:Date.now()+200000});
function fixture(p=marker()){
  const schema={cluster_id:"request_only",version:1,slot_definitions:{request:{type:"string"}},
    intents:[{intent:"request",required_slots:["request"],optional_slots:[],confirmation_slots:["request"]}],
    intake_profile:{required:["request"],optional:[],slotQuestions:{request:"What do you need?"}}};
  if(p!=="off") schema.realtime_pilot=p;
  let grant;
  const query=async(sql,v)=>{
    if(sql.includes("INSERT INTO public.voice_stream_grants")){
      grant=v;return {rows:[{token_hash:v[0],token_ciphertext:v[5]}]};
    }
    if(sql.includes("UPDATE public.voice_stream_grants")){
      if(!grant||!v.every((x,i)=>x===grant[i]))return {rows:[]};
      grant=null;return {rows:[{tenant_id:4,called_number:line}]};
    }
    if(sql.includes("tenant_voice_profile"))return {rows:[]};
    if(sql.includes("owner_confirmations"))return {rows:[{business_name:"Example"}]};
    if(sql.includes("tenant_phone_numbers"))return {rows:[{tenant_id:4,is_active:true,preferred_lang:"en-CA"}]};
    if(sql.includes("tenant_workflow_configs"))return {rows:[{workflow_id:"request_only",workflow_version:1,
      is_active:true,definition_active:true,schema_json:schema}]};
    throw Error("Unexpected SQL");
  };
  const resolve=createTenantResolver({query});
  return {query,resolve,route:()=>resolve({calledNumber:line,callSid,accountSid})};
}
class Socket extends EventEmitter{
  readyState=1; bufferedAmount=0; sent=[];
  send(text,cb){this.sent.push(JSON.parse(text));cb?.();this.emit("sent");}
  terminate(){this.readyState=3;this.emit("close");}
  deliver(type,data={}){this.emit("message",JSON.stringify({type,...data}));}
  delta(id,size=1600){this.deliver("response.output_audio.delta",{response_id:id,item_id:id+"-item",
    content_index:0,delta:Buffer.alloc(size,42).toString("base64")});}
  configure(){this.deliver("session.created");this.deliver("session.updated",{session:this.sent[0].session});}
}
const press=digit=>({event:"dtmf",streamSid,dtmf:{digit,track:"inbound_track"}});
const media=payload=>({event:"media",streamSid,media:{payload}});
async function rig(t){
  const route=await fixture().route(),phone=new Socket(),model=new Socket(),ends=[],timers=[],opens=[];
  const pilot=createPilot({route,phone,streamSid,open:()=>{opens.push(true);return model;},
    finish:(...args)=>ends.push(args),schedule:(fn,ms)=>{timers.push({fn,ms});return {};}});
  t.after(pilot.close);
  return {phone,model,ends,timers,opens,...pilot};
}
test("only a validated matching active window selects realtime",async()=>{
  const p=marker(),route=await fixture(p).route();
  assert.equal(pilotEnabled(route,p.start_ms),true);
  assert.equal(pilotEnabled(await fixture("off").route()),false);
  assert.throws(()=>pilotEnabled({...route}));
  assert.throws(()=>pilotEnabled(route,p.start_ms-1));
  assert.throws(()=>pilotEnabled(route,p.end_ms));
  for(const other of [null,{...p,line:"+14165550110"},{...p,tenant_id:5},{...p,end_ms:p.start_ms+300001}]){
    const invalid=await fixture(other).route();
    assert.throws(()=>pilotEnabled(invalid));
  }
});
test("silence and refusal do not open a provider connection",async t=>{
  for(const digit of ["0",null]){
    const r=await rig(t);
    r.accept(media("QUJD"));
    if(digit) r.accept(press(digit)); else r.timers.find(x=>x.ms===8500).fn();
    r.accept(press("1"));
    assert.equal(r.opens.length,0);assert.equal(r.ends.length,1);
  }
});
test("only post-consent audio and business context reach one tool-free session",async t=>{
  const r=await rig(t),m=r.model;
  r.accept(media("QUJD"));r.accept(press("1"));r.accept(press("1"));r.accept(media("REVG"));
  assert.deepEqual(m.sent,[]);m.configure();
  r.accept(media("R0hJ"));
  assert.equal(r.opens.length,1);
  const session=m.sent[0].session;
  assert.equal(session.audio.input.turn_detection.type,"semantic_vad");
  assert.equal(session.audio.input.turn_detection.interrupt_response,true);
  assert.equal(session.audio.output.format.type,"audio/pcmu");
  assert.deepEqual(session.tools,[]);assert.equal(session.tool_choice,"none");
  assert.match(session.instructions,/corrections/);assert.match(session.instructions,/Never claim to book/);
  assert.equal(m.sent[1].type,"response.create");
  assert.deepEqual(m.sent.slice(2).map(x=>x.audio),["REVG","R0hJ"]);
  for(const id of [line,callSid,accountSid,streamSid])assert.equal(JSON.stringify(m.sent).includes(id),false);
});
for(const done of [false,true])test("interrupt clears unheard audio "+(done?"after generation":"during generation"),async t=>{
  const {model:m,phone,accept}=await rig(t);
  accept(press("1"));m.configure();
  m.deliver("response.created",{response:{id:"a"}});m.delta("a");
  assert.deepEqual(phone.sent.map(x=>x.event),["media","mark","media","mark"]);
  accept(phone.sent[1]);
  if(done)m.deliver("response.done",{response:{id:"a",status:"completed"}});
  m.deliver("input_audio_buffer.speech_started");
  assert.equal(phone.sent.at(-1).event,"clear");
  assert.deepEqual(m.sent.at(-1),{type:"conversation.item.truncate",item_id:"a-item",content_index:0,audio_end_ms:100});
  m.delta("a");assert.equal(phone.sent.length,5);
  m.deliver("input_audio_buffer.speech_stopped");
  m.deliver("response.created",{response:{id:"b"}});m.delta("b",160);
  accept(phone.sent[3]);m.delta("a");
  assert.equal(phone.sent.length,7);
  m.deliver("input_audio_buffer.speech_started");
  assert.equal(m.sent.at(-1).audio_end_ms,0);
});
test("provider configuration drift, error and timeout close once without content in logs",async t=>{
  const logs=capture(t);
  for(const failure of ["tools","transcription","error","timeout","lifetime","audio"]){
    const r=await rig(t),m=r.model;
    r.accept(press("1"));m.deliver("session.created");
    const session=m.sent[0].session;
    if(failure==="tools")session.tools.push({name:"test"});
    if(failure==="transcription")session.audio.input.transcription={model:"test"};
    m.deliver("session.updated",{session});
    m.deliver("response.output_audio_transcript.delta",{delta:"private-data"});
    if(failure==="error")m.deliver("error",{error:{message:"private-data"}});
    if(failure==="timeout")r.timers.at(-1).fn();
    if(failure==="lifetime")r.timers.find(x=>x.ms===49000).fn();
    if(failure==="audio")r.accept(media(Buffer.alloc(400001).toString("base64")));
    assert.equal(m.readyState,3);assert.equal(r.ends.length,1);
    m.emit("error",new Error("private-data"));assert.equal(r.ends.length,1);
  }
  assert.doesNotMatch(JSON.stringify(logs),/private-data/);
});
test("signed HTTP and loopback WebSocket carry notice, DTMF, audio and cleanup", {timeout:6000},async t=>{
  const env={TWILIO_ACCOUNT_SID:accountSid,TWILIO_AUTH_TOKEN:"fixture",
    TWILIO_VOICE_WEBHOOK_URL:"https://example.test/twilio/voice",TWILIO_STREAM_URL:"wss://example.test/ws/twilio-stream"};
  const routing=createTwilioRouting({...fixture(),env}),model=new Socket(),opened=new EventEmitter();
  const controller=isolated("src/voice/sessionController.js",{"./workflowExtractor":{},"./workflowReplyComposer":{}});
  const route=isolated("src/routes/twilio.js",{
    dotenv:{config(){}}, "../../retriever":{}, "../../tts":{}, "../voice/sessionController":controller,
    "../voice/twilioRouting":{getRouting:()=>routing}, "../brain/utils/sttGoogle":{}, "../brain/utils/voiceProfileLoader":{},
    "../voice/realtimePilot":{pilotEnabled,createPilot:opts=>createPilot({...opts,open:()=>{opened.emit("ready");return model;}})}
  });
  const server=createVoiceServer(route);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>server.close());
  const host="127.0.0.1:"+server.address().port,body={CallSid:callSid,AccountSid:accountSid,To:line};
  const post=signature=>fetch("http://"+host+"/twilio/voice",{method:"POST",
    headers:{"x-twilio-signature":signature},body:new URLSearchParams(body)});
  assert.equal((await post("")).status,403);
  const res=await post(twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN,env.TWILIO_VOICE_WEBHOOK_URL,body));
  assert.equal(res.status,200);
  const xml=await res.text();
  assert.ok(xml.includes(NOTICE)&&xml.indexOf(NOTICE)<xml.indexOf("<Connect>"));
  assert.match(xml,/<Hangup/);assert.doesNotMatch(xml,/<Pause/);
  const routingToken=xml.match(/name="routingToken" value="([^"]+)"/)[1];
  const ws=new WebSocket("ws://"+host+"/ws/twilio-stream");
  t.after(()=>ws.terminate());await once(ws,"open");
  const ready=once(opened,"ready");
  const send=e=>ws.send(JSON.stringify(e));
  const start={streamSid,callSid,accountSid,customParameters:{routingToken}};
  send({event:"start",streamSid,start});send(media("QUJD"));send(press("1"));send(media("REVG"));
  await ready;
  const gotMedia=once(ws,"message");model.configure();
  model.deliver("response.created",{response:{id:"a"}});model.delta("a",160);
  const frame=JSON.parse((await gotMedia)[0]);
  assert.equal(frame.streamSid,streamSid);assert.equal(frame.event,"media");
  assert.deepEqual(model.sent.filter(e=>e.type==="input_audio_buffer.append").map(e=>e.audio),["REVG"]);
  assert.equal(await routing.consumeStart(start),null);
  const closed=once(ws,"close");send({event:"stop",streamSid});await closed;assert.equal(model.readyState,3);
});

function fire(r,ms){r.timers.find(timer=>timer.ms===ms).fn();}
function startReply(r,id,closing=false){
  r.model.deliver("response.created",{response:{id,metadata:closing?{phase:"closing"}:{}}});
}
function finishReply(r,id){
  r.model.deliver("response.done",{response:{id,status:"completed"}});
}
async function inCall(t){
  const r=await rig(t);
  r.accept(press("1"));r.model.configure();
  startReply(r,"hello");r.model.delta("hello",160);finishReply(r,"hello");
  r.accept(r.phone.sent.at(-1));
  return r;
}
test("5.3 seconds queued at wrap-up finish before goodbye, then final playback closes once",async t=>{
  const r=await inCall(t),m=r.model;
  m.deliver("input_audio_buffer.speech_started");m.deliver("input_audio_buffer.speech_stopped");
  startReply(r,"last");m.delta("last",42400);finishReply(r,"last");
  fire(r,38000);
  const last=r.phone.sent.at(-1);
  r.accept(r.phone.sent.at(-3));
  assert.equal(m.sent.filter(e=>e.type==="response.create").length,1);
  r.accept(last);
  const bye=m.sent.at(-1).response;
  assert.equal(bye.metadata.phase,"closing");
  assert.equal(bye.conversation,"none");assert.deepEqual(bye.input,[]);
  assert.match(bye.instructions,/Goodbye/);
  r.accept(last);r.accept(media("QUJD"));fire(r,42000);
  assert.equal(m.sent.filter(e=>e.type==="response.create").length,2);
  assert.equal(m.sent.at(-1).response,bye);
  startReply(r,"bye",true);m.delta("bye");finishReply(r,"bye");
  r.accept(r.phone.sent.at(-3));assert.equal(r.ends.length,0);
  r.accept(r.phone.sent.at(-1));assert.equal(r.ends[0][0],1000);
  assert.equal(r.phone.sent.some(e=>e.event==="clear"),false);
  fire(r,49000);assert.equal(r.ends.length,1);
});
test("in-progress speech can finish and pending reply survives wrap-up",async t=>{
  const r=await inCall(t),m=r.model;
  m.deliver("input_audio_buffer.speech_started");fire(r,38000);r.accept(media("QUJD"));
  assert.equal(m.sent.at(-1).audio,"QUJD");
  m.deliver("input_audio_buffer.speech_stopped");r.accept(media("REVG"));
  assert.equal(m.sent.at(-1).audio,"QUJD");
  startReply(r,"last");m.delta("last",160);r.accept(r.phone.sent.at(-1));
  assert.equal(m.sent.at(-1).audio,"QUJD");
  finishReply(r,"last");assert.equal(m.sent.at(-1).response.metadata.phase,"closing");
  startReply(r,"bye",true);m.delta("bye");r.accept(r.phone.sent.at(-1));
  assert.equal(r.ends.length,0);finishReply(r,"bye");assert.equal(r.ends.length,1);
});
test("late automatic responses cannot replace or interrupt the sign-off",async t=>{
  const r=await inCall(t),m=r.model;
  m.deliver("input_audio_buffer.speech_started");fire(r,38000);fire(r,42000);
  assert.equal(m.sent.at(-1).response.metadata.phase,"closing");
  const n=r.phone.sent.length;
  m.deliver("input_audio_buffer.speech_stopped");startReply(r,"late");m.delta("late",42400);
  finishReply(r,"late");assert.equal(r.phone.sent.length,n);
  startReply(r,"bye",true);m.delta("bye",160);
  m.deliver("input_audio_buffer.speech_started");
  assert.equal(r.phone.sent.at(-1).event,"mark");
  finishReply(r,"bye");r.accept(r.phone.sent.at(-1));assert.equal(r.ends.length,1);
});
test("missing acknowledgments cannot extend the 49-second cap or produce a false goodbye",async t=>{
  const records=capture(t),r=await inCall(t);
  fire(r,38000);startReply(r,"bye",true);r.model.delta("bye",160);finishReply(r,"bye");
  assert.equal(r.ends.length,0);fire(r,49000);r.accept(r.phone.sent.at(-1));
  assert.equal(r.ends.length,1);assert.match(JSON.stringify(records),/RT_LIMIT/);
  assert.doesNotMatch(JSON.stringify(records),/RT_GOODBYE_PLAYED/);
});
test("generation twelve is reserved for the closing message",async t=>{
  const r=await inCall(t),m=r.model;
  for(let n=2;n<=11;n++){
    const id="reply"+n;
    m.deliver("input_audio_buffer.speech_started");m.deliver("input_audio_buffer.speech_stopped");
    startReply(r,id);m.delta(id,160);finishReply(r,id);r.accept(r.phone.sent.at(-1));
  }
  assert.equal(m.sent.at(-1).response.metadata.phase,"closing");
  startReply(r,"bye",true);m.delta("bye",160);finishReply(r,"bye");r.accept(r.phone.sent.at(-1));
  assert.equal(r.ends.length,1);assert.equal(r.ends[0][0],1000);
});
test("wrap timers never start a provider before consent or after teardown",async t=>{
  const r=await rig(t);fire(r,38000);fire(r,42000);assert.equal(r.opens.length,0);
  const active=await inCall(t);active.close();fire(active,38000);fire(active,42000);
  assert.equal(active.model.sent.filter(e=>e.type==="response.create").length,1);
});

test("pilot retains the smaller cap and marks playback only after both completion and final acknowledgment",async t=>{
  const records=capture(t),r=await inCall(t);
  assert.equal(r.model.sent[0].session.max_output_tokens,180);
  const played=()=>records.filter(l=>l.args[0]?.event==="RT_REPLY_PLAYED").length;
  assert.equal(played(),1);
  startReply(r,"x");r.model.delta("x");r.accept(r.phone.sent.at(-1));
  assert.equal(played(),1);
  finishReply(r,"x");r.accept(r.phone.sent.at(-1));
  assert.equal(played(),2);
});
test("incomplete audio is never reported as a completed reply, retried or logged with content",async t=>{
  const records=capture(t),r=await inCall(t);
  for(const reason of ["max_output_tokens","content_filter","private-data"]){
    records.length=0;
    const id="reply-"+reason;
    startReply(r,id);r.model.delta(id,54400);
    r.model.deliver("response.done",{response:{id,status:"incomplete",status_details:{reason},output:["private-data"]}});
    r.accept(r.phone.sent.at(-1));
    const events=records.map(l=>l.args[0]?.event);
    assert.ok(events.includes(reason==="max_output_tokens"?"RT_TOKEN_LIMIT":"RT_INCOMPLETE"));
    assert.ok(!events.includes("RT_REPLY_SENT")&&!events.includes("RT_REPLY_PLAYED"));
    assert.doesNotMatch(JSON.stringify(records),/private-data/);
    assert.equal(r.model.sent.filter(e=>e.type==="response.create").length,1);
    assert.equal(r.ends.length,0);
  }
  startReply(r,"retry-by-caller");r.model.delta("retry-by-caller");finishReply(r,"retry-by-caller");
  r.accept(r.phone.sent.at(-1));
  assert.ok(records.some(l=>l.args[0]?.event==="RT_REPLY_PLAYED"));
});
