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
const { createVoiceServer, validateConfig } = require('../voice-only');
const { createTenantResolver } = require('../src/voice/tenantResolver');
const { createTwilioRouting } = require('../src/voice/twilioRouting');
const { getSession } = require('../src/voice/voiceSessionStore');

const env = {
  DATABASE_URL:'fixture', OPENAI_API_KEY:'fixture', TWILIO_AUTH_TOKEN:'fixture',
  TWILIO_ACCOUNT_SID:'AC'+'1'.repeat(32),
  TWILIO_VOICE_WEBHOOK_URL:'https://example.test/twilio/voice',
  TWILIO_STREAM_URL:'wss://example.test/ws/twilio-stream'
};

test('voice pilot rejects missing configuration and unexpected endpoints before listen', () => {
  validateConfig(env);
  for (const key of Object.keys(env)) assert.throws(()=>validateConfig({...env,[key]:''}));
  for (const url of ['ws://example.test/ws/twilio-stream',env.TWILIO_STREAM_URL+'?tenant=1','invalid']) {
    assert.throws(()=>validateConfig({...env,TWILIO_STREAM_URL:url}));
  }
});

test('pilot HTTP and WebSocket round trip using simulated speech', {timeout:20000}, async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec('CREATE TABLE master_tenants (id integer PRIMARY KEY, preferred_lang text, region text)');
  for (const file of ['007_secure_voice_routing','008_voice_webhook_retries','019_pending_voice_enrollments']) {
    await db.exec(readFileSync(join(__dirname,'../migrations',file+'.sql'),'utf8'));
  }
  const query = (sql,values)=>db.query(sql,values);
  const routing = createTwilioRouting({query,resolve:createTenantResolver({query}),env});
  const replies = [];
  const audio = new EventEmitter();
  audio.destroy = ()=>audio.removeAllListeners();
  audio.write = ()=>{
    audio.emit('data',{speechEventType:'SPEECH_ACTIVITY_BEGIN'});
    audio.emit('data',{results:[{isFinal:true,alternatives:[{transcript:'business hours'}]}]});
    audio.emit('data',{speechEventType:'SPEECH_ACTIVITY_END'});
    return true;
  };
  const stt = isolated('src/brain/utils/sttGoogle.js',{
    '@google-cloud/speech':{SpeechClient:class { streamingRecognize(){return audio;} }}
  });
  const controller = isolated('src/voice/sessionController.js',{
    './workflowExtractor':{}, './workflowReplyComposer':{}
  });
  const route = isolated('src/routes/twilio.js',{
    dotenv:{config(){}}, '../../retriever':{}, '../voice/sessionController':controller,
    '../voice/twilioRouting':{getRouting:()=>routing}, '../brain/utils/sttGoogle':stt,
    '../brain/utils/voiceProfileLoader':{getTenantVoiceProfile:async()=>null},
    '../../tts':{synthesizeSpeech:async text=>{replies.push(text);return Buffer.alloc(800,0xff);}}
  });
  const server = createVoiceServer(route);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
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

  await t.test('account and provisioning routes are absent and health is available',async()=>{
    assert.equal((await fetch(base+'/health')).status,200);
    for(const path of ['/tenant/login','/tenant/provision','/public/signup','/public/login','/tenant/voice-profile']){
      assert.equal((await fetch(base+path,{method:'POST'})).status,404);
    }
    assert.equal((await fetch(base+'/tenant/profile')).status,404);
  });
  await t.test('unverified requests, enrollment and inactive assignment cannot start a stream',async()=>{
    assert.equal((await post('')).status,403);
    await query("INSERT INTO aca_pending_voice_enrollments VALUES ('Example','owner@example.test',$1,now())",[body.To]);
    assert.equal((await post()).status,403);
    await db.exec("INSERT INTO master_tenants VALUES (28,'en-CA','CA')");
    await query('INSERT INTO tenant_phone_numbers VALUES ($1,28,false)',[body.To]);
    assert.equal((await post()).status,403);
    assert.equal((await query('SELECT 1 FROM voice_stream_grants')).rows.length,0);
  });
  const schema = {cluster_id:'intake',version:1,slot_definitions:{request:{type:'string'}},
    intents:[{intent:'request',required_slots:['request'],optional_slots:[],confirmation_slots:['request']}],
    intake_profile:{required:['request'],optional:[],slotQuestions:{request:'What do you need?'}}};
  await query("INSERT INTO voice_workflow_definitions VALUES ('intake',1,$1,true)",[JSON.stringify(schema)]);
  await db.exec("INSERT INTO tenant_workflow_configs VALUES (28,'intake',1,true); UPDATE tenant_phone_numbers SET is_active=true WHERE tenant_id=28");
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
        if(frame.event==='mark'){ws.off('message',onMessage);resolve();}
      }
      ws.on('message',onMessage);
    });
    const greeting = marked();
    ws.send(start);
    await greeting;
    assert.equal(getSession(callSid).tenantId,28);
    const responseMark = marked();
    const payload=Buffer.from(Array.from({length:160},(_,i)=>i%16<8?0x9e:0x1e)).toString('base64');
    ws.send(JSON.stringify({event:'media',streamSid,media:{payload}}));
    await responseMark;
    assert.deepEqual(events,['media','mark','clear','media','mark']);
    assert.match(replies[1],/verified hours/i);
    ws.send(JSON.stringify({event:'stop',streamSid}));
    await once(ws,'close');
    assert.equal(getSession(callSid),undefined);
  });
  await t.test('a consumed grant cannot open another call',async()=>{
    const ws = await open();
    ws.send(start);
    assert.equal((await once(ws,'close'))[0],1008);
    assert.equal(replies.length,2);
  });
});
