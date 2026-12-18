'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once, EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const WebSocket = require('ws');
const twilio = require('twilio');
const { isolated } = require('./helpers/isolated.cjs');

const { createTenantResolver } = require('../src/voice/tenantResolver');
const { createTwilioRouting } = require('../src/voice/twilioRouting');
const { getSession } = require('../src/voice/voiceSessionStore');

const env = {
  DATABASE_URL:'fixture', OPENAI_API_KEY:'fixture', TWILIO_AUTH_TOKEN:'fixture',
  TWILIO_ACCOUNT_SID:'AC'+'1'.repeat(32),
  TWILIO_VOICE_WEBHOOK_URL:'https://example.test/twilio/voice',
  TWILIO_STREAM_URL:'wss://example.test/ws/twilio-stream'
};

test('shared application signed HTTP and WebSocket round trip', {timeout:40000}, async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec('CREATE TABLE master_tenants (id integer PRIMARY KEY, preferred_lang text, region text, email text); CREATE TABLE businesses(id integer PRIMARY KEY, name text)');
  for (const file of ['007_secure_voice_routing','008_voice_webhook_retries','019_pending_voice_enrollments','020_voice_profile_compatibility','021_voice_owner_confirmation']) {
    await db.exec(readFileSync(join(__dirname,'../migrations',file+'.sql'),'utf8'));
  }
  const query = (sql,values)=>db.query(sql,values);
  // Offline Flite (slt) speech fixtures, mono G.711 mu-law at 8 kHz.
  // Decode to PCM24k as a provider stub. Production tts.js must encode the
  // same speech, with every frame surviving the real WebSocket round trip.
  const replies = [], received = [];
  const samples = ['greeting','hours'].map(key=>Buffer.from(readFileSync(
    join(__dirname,'fixtures','pilot-'+key+'.ulaw.b64'),'ascii'),'base64'));
  function expand(sample){
    const pcm = Buffer.alloc(sample.length*6);
    for(let i=0;i<sample.length;i++){
      const u = sample[i]^255;
      const v = (((u&15)*8+132) << ((u>>4)&7))-132;
      for(let k=0;k<3;k++) pcm.writeInt16LE(u&128 ? -v : v,i*6+k*2);
    }
    return pcm;
  }
  const audio = new EventEmitter();
  audio.destroy = ()=>audio.removeAllListeners();
  audio.write = ()=>{
    audio.emit('data',{speechEventType:'SPEECH_ACTIVITY_BEGIN'});
    audio.emit('data',{results:[{isFinal:true,alternatives:[{transcript:'business hours'}]}]});
    audio.emit('data',{speechEventType:'SPEECH_ACTIVITY_END'});
    return true;
  };
  // Only the provider boundaries and database transport are fixtures.
  // Keep the real shared app, media router, speech adapter and controller.
  const http = require('node:http');
  const fake=(mod,value)=>{
    const filename=require.resolve(mod);
    require.cache[filename]={id:filename,filename,loaded:true,exports:value};
  };
  fake('../src/db/pool',{query:async (sql,values)=>{
    const result=await query(sql,values);
    return {...result,rowCount:result.rows.length};
  }});
  fake('@google-cloud/speech',{SpeechClient:class{streamingRecognize(){return audio;}}});
  const OpenAI = require('openai');
  class TestAI extends OpenAI {
    constructor(...args) {
      super(...args);
      this.audio.speech.create=async req=>{
        assert.equal(req.response_format,'pcm');
        const pcm=expand(samples[replies.length]);
        replies.push(req.input);
        return {arrayBuffer:async()=>pcm};
      };
    }
  }
  Object.defineProperty(TestAI,'OpenAI',{value:TestAI});
  Object.defineProperty(TestAI,'default',{value:TestAI});
  fake('openai', TestAI);
  const originals=[];
  const prosody = require('../src/brain/utils/prosodyEngine');
  const shape = prosody.applyProsody;
  prosody.applyProsody=(text,opts)=>{ originals.push(text); return shape(text,opts); };
  let server;
  const listen=http.Server.prototype.listen;
  http.Server.prototype.listen=function(port,cb){
    server=this;
    return listen.call(this,0,'127.0.0.1',cb);
  };
  try {require('../index.js');} finally {http.Server.prototype.listen=listen;}
  assert.ok(server);
  if(!server.listening) await once(server,'listening');
  const controller=require('../src/voice/sessionController');
  console.log('SHARED_INDEX_STARTED');
  const sockets = [];
  t.after(()=>{for(const ws of sockets) ws.terminate();server.close();});
  const host = '127.0.0.1:'+server.address().port;
  const base = 'http://'+host;
  const callSid = 'CA'+'2'.repeat(32), streamSid = 'MZ'+'3'.repeat(32);
  const body = {CallSid:callSid,AccountSid:env.TWILIO_ACCOUNT_SID,To:'+14165550129'};
  const sign = twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN,env.TWILIO_VOICE_WEBHOOK_URL,body);
  const post = (signature=sign)=>fetch(base+'/twilio/voice',{
    method:'POST', headers:{'x-twilio-signature':signature}, body:new URLSearchParams(body)
  });

  await t.test('shared account and health routes',async()=>{
    const health=await fetch(base+'/health');
    assert.equal(health.status,200);
    assert.equal((await health.json()).service,'ACA-Orchestrator');
    assert.equal((await fetch(base+'/')).status,200);
    for(const path of ['/tenant/login','/tenant/provision','/public/login','/public/signup']){
      const r=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({tenant_id:28,email:'owner@example.test',business_name:'Example'})});
      console.log('SHARED_GUARD',path,r.status);
      if(path.startsWith('/tenant/')) {
        assert.equal(r.status,403);
        assert.equal((await r.json()).error,'verified_onboarding_required');
      }else assert.ok([403,404].includes(r.status));
    }
    for(const path of ['/tenant/profile','/tenant/voice-profile','/monitor/resilience']){
      assert.equal((await fetch(base+path)).status,401,path);
    }
    console.log('SHARED_ACCOUNT_GUARD_OK');
  });
  await t.test('unverified requests, enrollment and inactive assignment cannot start a stream',async()=>{
    assert.equal((await post('')).status,403);
    await query("INSERT INTO aca_pending_voice_enrollments VALUES ('Alphine AI','owner@example.test',$1,now())",[body.To]);
    assert.equal((await post()).status,403);
    await db.exec("INSERT INTO master_tenants VALUES (28,'en-CA','CA','owner@example.test'); INSERT INTO businesses VALUES (28,'Alphine AI')");
    await query('INSERT INTO tenant_phone_numbers VALUES ($1,28,false)',[body.To]);
    assert.equal((await post()).status,403);
    assert.equal((await query('SELECT 1 FROM voice_stream_grants')).rows.length,0);
  });
  const schema = {cluster_id:'request_only',version:1,slot_definitions:{request:{type:'string'}},
    intents:[{intent:'request',required_slots:['request'],optional_slots:[],confirmation_slots:['request']}],
    intake_profile:{required:['request'],optional:[],slotQuestions:{request:'What do you need?'}}};
  await query("INSERT INTO voice_workflow_definitions VALUES ('request_only',1,$1,true)",[JSON.stringify(schema)]);
  await db.exec("INSERT INTO tenant_workflow_configs VALUES (28,'request_only',1,true); UPDATE tenant_phone_numbers SET is_active=true WHERE tenant_id=28");
  await t.test('mail receipt alone grants no access and a mismatched identity fails closed',async()=>{
    assert.equal((await post()).status,403);
    await query("INSERT INTO aca_voice_owner_confirmations SELECT phone_number,business_name,owner_email,now(),repeat('a',64),null FROM aca_pending_voice_enrollments");
    assert.equal((await post()).status,403);
    await assert.rejects(db.exec("UPDATE aca_pending_voice_enrollments SET business_name='Other'"),error=>['23001','23503'].includes(error.code));
    await db.exec("UPDATE aca_voice_owner_confirmations SET tenant_id=28; UPDATE businesses SET name='Other'");
    assert.equal((await post()).status,403);
    await db.exec("UPDATE businesses SET name='Alphine AI'; UPDATE master_tenants SET email='other@example.test'");
    assert.equal((await post()).status,403);
    await db.exec("UPDATE master_tenants SET email='owner@example.test'");
    assert.equal((await query('SELECT 1 FROM voice_stream_grants')).rows.length,0);
  });
  const response = await post();
  assert.equal(response.status,200);
  const xml = await response.text();
  assert.ok(xml.includes(env.TWILIO_STREAM_URL));
  const routingToken = xml.match(/name="routingToken" value="([^"]+)"/)[1];
  async function open(){
    const ws = new WebSocket('ws://'+host+'/ws/twilio-stream');
    sockets.push(ws);
    await once(ws,'open');
    return ws;
  }
  const start = JSON.stringify({event:'start',streamSid,start:{streamSid,callSid,accountSid:body.AccountSid,customParameters:{routingToken}}});
  await t.test('signed call receives greeting and a response on real loopback sockets',async()=>{
    const ws = await open();
    const events = [];
    const marked = ()=>new Promise(resolve=>{
      function onMessage(data){
        const frame = JSON.parse(data);
        events.push(frame.event);
        if(frame.event==='media') received.push(Buffer.from(frame.media.payload,'base64'));
        if(frame.event==='mark'){ws.off('message',onMessage);resolve();}
      }
      ws.on('message',onMessage);
    });
    const greeting = marked();
    console.log('SHARED_STREAM_OPEN');
    ws.send(start);
    await greeting;console.log('SHARED_GREETING_RECEIVED');
    assert.equal(getSession(callSid).tenantId,28);
    const responseMark = marked();
    const payload=Buffer.from(Array.from({length:160},(_,i)=>i%16<8?0x9e:0x1e)).toString('base64');
    ws.send(JSON.stringify({event:'media',streamSid,media:{payload}}));
    await responseMark;console.log('SHARED_RESPONSE_RECEIVED');
    assert.deepEqual(events,['media','mark','clear','media','mark']);
    assert.equal(originals[0],'Thanks for calling Alphine AI. How can I help?');
    assert.equal(replies[0],'Thanks for calling Alphine AI. ... How can I help?');
    assert.equal(originals[1],'I don’t have verified hours. What would you like to request?');
    assert.equal(replies[1],'I don’t have verified hours. ... What would you like to request?');
    console.log('SHARED_GREETING_AND_PAUSES_VERIFIED');
    assert.equal(received.length,2);
    for(let i=0;i<2;i++){
      const media = received[i];
      assert.equal(media.length,samples[i].length);
      assert.ok(media.length>8000);
      assert.ok(media.filter(x=>x!==255 && x!==127).length>8000);
      // G.711 has two equivalent zero encodings.
      assert.ok(expand(media).equals(expand(samples[i])));
      console.log('VERIFIED_SPEECH_8KHZ',i,media.length);
    }
    const intent = await controller.handleCallerTurn({callSid,transcript:'Book a visit tomorrow'});
    assert.match(intent.replyText,/won’t send it or make a booking/);
    assert.equal(getSession(callSid).slots.request,'Book a visit tomorrow');
    const who = await controller.handleCallerTurn({callSid,transcript:'Who is this?'});
    assert.match(who.replyText,/Alphine AI/);
    assert.equal(getSession(callSid).slots.request,'Book a visit tomorrow');
    ws.send(JSON.stringify({event:'stop',streamSid}));
    await once(ws,'close');
    assert.equal(getSession(callSid),undefined);
  });
  await t.test('a consumed grant cannot open another call',async()=>{
    const ws = await open();
    ws.send(start);
    assert.equal((await once(ws,'close'))[0],1008);
    assert.equal(replies.length,2);
    await db.exec('UPDATE tenant_phone_numbers SET is_active=false');
    assert.equal((await post()).status,403);
    assert.equal((await fetch(base+'/health')).status,200);
    console.log('SHARED_VOICE_COMPLETE');
  });
});
