"use strict";
const assert = require("node:assert/strict");
const {test} = require("node:test");
const {EventEmitter} = require("node:events");
const {setTimeout:delay} = require("node:timers/promises");
const {isolated} = require("./helpers/isolated.cjs");
const {createTenantResolver} = require("../src/voice/tenantResolver");
const {getSession} = require("../src/voice/voiceSessionStore");
const {requestReply} = require("../src/voice/requestConversation");
const {informationTurn} = require("../src/voice/informationTurn");
const {deliveryScope,streamAudio} = require("../src/voice/phoneAudio");

function chat() {
  const session={slots:{}};
  return { session, say:words=>requestReply(session,words,informationTurn(words,"en-CA","Example")) };
}
test("hours, a follow-up, and repetition stay on topic without making up a schedule",()=>{
  const {say,session}=chat();
  assert.match(say("What are your business hours?"),/verified hours/);
  const response=say("How about Friday?");
  assert.match(response,/can’t confirm.*Friday/);
  assert.equal(say("Could you say that again?"),response);
  assert.equal(session.slots.request,undefined);
  assert.match(say("Who is this?"),/Example/);
});
test("caller corrections keep the original request in this call only",()=>{
  const {say,session}=chat();
  assert.match(say("Book a visit tomorrow"),/can’t book/);
  assert.match(say("It’s for a private issue"),/change/);
  assert.match(say("No, make it Monday."),/Monday/);
  assert.match(say("What did I ask for?"),/appointment for Monday/);
  assert.match(session.slots.request,/private issue/);
  assert.match(say("Did you book it?"),/Nothing was sent or booked/);
  assert.match(chat().say("What did I ask for?"),/haven’t/);
  say("Start over");
  assert.equal(session.slots.request,undefined);
  assert.match(say("What did I ask for?"),/haven’t/);
});
test("callback, line check, clarification and goodbye never speak back private text",()=>{
  const {say}=chat();
  assert.match(say("Please call me back at 4165550101"),/can’t send/);
  assert.match(say("Can you hear me?"),/hear you/);
  assert.match(say("What did I ask for?"),/callback/);
  assert.doesNotMatch(say("Repeat that"),/4165550101/);
  assert.match(say("No"),/change/);
  assert.match(say("Goodbye"),/Bye/);
});

function speech(create, axios={}) {
  return isolated("tts.js",{
    "./src/brain/utils/voiceProfileLoader":{getTenantVoiceProfile:async()=>null},
    "./src/brain/utils/accentShaper":{applyAccentShaping:x=>x},
    "./src/brain/utils/prosodyEngine":{applyProsody:x=>x},
    "./src/brain/utils/fillers":{injectFillers:x=>x},
    axios,openai:class {constructor(){this.audio={speech:{create}};}}
  },{OPENAI_API_KEY:"fixture",ELEVENLABS_API_KEY:"fixture",TTS_PROVIDER:"openai"});
}
test("unaligned PCM chunks preserve every sample and respect downstream backpressure",async()=>{
  const pcm=Buffer.alloc(9600+6*47);
  for(let i=0;i<pcm.length;i++) pcm[i]=i%251;
  const chunks=[];
  let advanced=false;
  async function* body(){
    yield pcm.subarray(0,1);
    yield pcm.subarray(1,963);
    advanced=true;
    yield pcm.subarray(963);
  }
  const tts=speech(async()=>({body:body(),arrayBuffer:async()=>pcm}));
  const reference=await tts.synthesizeSpeech("Hello");
  const out=await tts.synthesizeSpeech("Hello","en-CA",{signal:new AbortController().signal,
    onAudio:async b=>{await delay(1);if(!chunks.length)assert.equal(advanced,false);chunks.push(b);}});
  assert.deepEqual(Buffer.concat(chunks),reference);
  assert.equal(out.streamedBytes,reference.length);
  assert.ok(chunks.every(b=>b.length<=640));
});
test("alternate provider delivers raw mu-law while previews keep their original response type",async()=>{
  const audio=Buffer.alloc(683,33);
  const axios={post:async(url,body,options)=>{
    if(options.responseType==="stream"){
      assert.match(url,/\/stream\?output_format=ulaw_8000/);
      return {data:(async function*(){yield audio.subarray(0,231);yield audio.subarray(231)})()};
    }
    assert.equal(options.responseType,"arraybuffer");
    assert.doesNotMatch(url,/\/stream\?/);
    return {data:audio};
  }};
  const tts=speech(null,axios),chunks=[];
  const opts={provider:"elevenlabs",explicitVoiceId:"fixture"};
  await tts.synthesizeSpeech("Hi","en-CA",{...opts,onAudio:b=>chunks.push(b),signal:new AbortController().signal});
  assert.deepEqual(Buffer.concat(chunks),audio);
  assert.deepEqual(await tts.synthesizeSpeech("Hi","en-CA",opts),audio);
});
test("truncated or empty synthesis never counts as a complete reply",async()=>{
  const scope=deliveryScope();
  try {
    await assert.rejects(streamAudio([Buffer.alloc(3)],b=>b,()=>{},scope.signal),/INCOMPLETE/);
    await assert.rejects(streamAudio([],null,()=>{},scope.signal),/EMPTY/);
  } finally {scope.finish();}
});

async function harness(t,create){
  const callSid="CA"+"a".repeat(32),streamSid="MZ"+"b".repeat(32);
  const schema={cluster_id:"request_only",version:1,slot_definitions:{request:{type:"string"}},
    intents:[{intent:"request",required_slots:["request"],optional_slots:[],confirmation_slots:["request"]}],
    intake_profile:{required:["request"],optional:[],slotQuestions:{request:"What do you need?"}}};
  const routing=await createTenantResolver({query:async sql=>({rows:[
    sql.includes("owner_confirmations")?{business_name:"Example"}:
    sql.includes("tenant_phone_numbers")?{tenant_id:4,is_active:true,preferred_lang:"en-CA"}:
    {workflow_id:"request_only",workflow_version:1,is_active:true,definition_active:true,schema_json:schema}
  ]})})({calledNumber:"+14165550105",callSid,accountSid:"fixture"});
  assert.ok(routing.ok);
  const controller=isolated("src/voice/sessionController.js",{"./workflowExtractor":{},"./workflowReplyComposer":{}});
  const sent=[],audio=[];
  let stt;
  const route=isolated("src/routes/twilio.js",{
    dotenv:{config(){}}, "../../retriever":{},"../voice/sessionController":controller,
    "../voice/twilioRouting":{getRouting:()=>({consumeStart:async()=>routing})},
    "../brain/utils/sttGoogle":{createStreamingTranscriber(c){stt=c;return {writeAudio:b=>audio.push(b),destroy(){}};}},
    "../brain/utils/voiceProfileLoader":{getTenantVoiceProfile:async()=>null},
    "../../tts":speech(create)
  });
  const ws=Object.assign(new EventEmitter(),{readyState:1,
    send(data,cb){sent.push(JSON.parse(data));cb?.();},
    close(){this.readyState=3;this.emit("close");}
  });
  await route.handleTwilioStream(ws,{});
  t.after(()=>ws.close());
  const deliver=frame=>ws.listeners("message")[0](JSON.stringify({streamSid,...frame}));
  const begin=()=>deliver({event:"start",start:{streamSid,callSid}});
  const media=b=>deliver({event:"media",media:{payload:b.toString("base64")}});
  return {sent,begin,deliver,media,audio,stt:()=>stt,session:()=>getSession(callSid)};
}
async function until(predicate){
  const end=Date.now()+1500;
  while(!predicate() && Date.now()<end)await delay(5);
  assert.ok(predicate());
}
test("phone transport receives first frame before provider finishes, then one final mark",async t=>{
  const gate=Promise.withResolvers();
  const h=await harness(t,async (request,options)=>({body:(async function*(){
    assert.match(request.instructions,/conversational/);
    assert.equal(options.maxRetries,0);
    yield Buffer.alloc(960,8); await gate.promise;yield Buffer.alloc(960,9);
  })()}));
  const start=h.begin();
  await until(()=>h.sent.length);
  assert.deepEqual(h.sent.map(f=>f.event),["media"]);
  assert.equal(h.session().state,"speaking");
  gate.resolve();await start;
  assert.deepEqual(h.sent.map(f=>f.event),["media","media","mark"]);
  await h.deliver(h.sent[2]);
  assert.equal(h.session().state,"awaiting_input");
});
test("single spike ignored, genuine interruption clears once and cancels old synthesis",async t=>{
  const gate=Promise.withResolvers();let signal,count=0;
  const h=await harness(t,async (req,options)=>{
    const n=++count;
    if(n===1) signal=options.signal;
    return {body:(async function*(){
      yield Buffer.alloc(960,8);
      if(n===1){await gate.promise;yield Buffer.alloc(960,9);}
    })()};
  });
  const running=h.begin();
  await until(()=>h.sent.length);
  const click=Buffer.alloc(160,255);click[0]=0;
  await h.media(click);
  assert.equal(h.sent.length,1);
  await h.media(Buffer.alloc(160,0x9e));
  assert.ok(signal.aborted);
  assert.equal(h.audio.length,1);
  h.stt().onFinal("Who is this?");
  await until(()=>h.sent.some(f=>f.event==="mark"));
  gate.resolve();await running;
  assert.deepEqual(h.sent.map(f=>f.event),["media","clear","media","mark"]);
  assert.equal(h.session().state,"speaking");
});
test("partial provider failure clears unplayed bytes and leaves the line listening",async t=>{
  const h=await harness(t,async()=>({body:(async function*(){
    yield Buffer.alloc(960,4);throw new Error("fixture");
  })()}));
  await h.begin();
  assert.deepEqual(h.sent.map(f=>f.event),["media","clear"]);
  assert.equal(h.session().state,"listening");
});
test("a follow-up can speak before an interrupted, stalled provider finishes",async t=>{
  const gate=Promise.withResolvers();
  let count=0;
  const h=await harness(t,async()=>{const n=++count;return {body:(async function*(){
    yield Buffer.alloc(960,8);
    if(n===2){await gate.promise;yield Buffer.alloc(960,9);}
  })()};});
  await h.begin();
  await h.media(Buffer.alloc(160,0x9e));
  h.stt().onFinal("What are your hours?");
  await until(()=>h.sent.length===4);
  await h.media(Buffer.alloc(160,0x9e));
  h.stt().onFinal("How about tomorrow?");
  await until(()=>h.sent.length>=7);
  gate.resolve();
  await delay(10);
  assert.deepEqual(h.sent.map(x=>x.event),["media","mark","clear","media","clear","media","mark"]);
  assert.match(h.session().lastAssistantReply,/tomorrow/);
});
test("a click before any words does not cancel the greeting, and hang-up cancels generation",async t=>{
  const gate=Promise.withResolvers();
  let signal;
  const h=await harness(t,async(req,opts)=>{
    signal=opts.signal;
    return {body:(async function*(){await gate.promise;yield Buffer.alloc(960);})()};
  });
  const running=h.begin();
  await until(()=>signal);
  h.stt().onSpeechStart();
  h.stt().onSpeechEnd();
  assert.equal(signal.aborted,false);
  await h.deliver({event:"stop"});
  assert.ok(signal.aborted);
  gate.resolve();
  await running;
  assert.deepEqual(h.sent,[]);
  assert.equal(h.session(),undefined);
});
test("installed OpenAI SDK forwards PCM before HTTP completion on loopback", {timeout:6000},async t=>{
  const {createServer}=require("node:http");
  const {once}=require("node:events");
  const OpenAI=require("openai");
  const gate=Promise.withResolvers();
  let finished=false;
  const server=createServer(async(req,res)=>{
    req.resume();
    res.writeHead(200,{"content-type":"application/octet-stream"});
    res.write(Buffer.alloc(961,3));
    await gate.promise;
    res.end(Buffer.alloc(959,5));
    finished=true;
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const scope=deliveryScope();
  t.after(()=>{gate.resolve();scope.abort();scope.finish();server.closeAllConnections();server.close();});
  const baseURL="http://127.0.0.1:"+server.address().port;
  class Local extends OpenAI {constructor(){super({apiKey:"fixture",baseURL,maxRetries:0});}}
  const tts=isolated("tts.js",{openai:Local,
    "./src/brain/utils/voiceProfileLoader":{getTenantVoiceProfile:async()=>null}
  },{OPENAI_API_KEY:"fixture",TTS_PROVIDER:"openai"});
  const chunks=[];
  const pending=tts.synthesizeSpeech("Hello","en-CA",{signal:scope.signal,
    onAudio:b=>chunks.push(b)});
  await until(()=>chunks.length);
  assert.equal(finished,false);
  assert.equal(chunks[0].length,160);
  gate.resolve();
  assert.equal((await pending).streamedBytes,320);
  assert.equal(finished,true);
});
