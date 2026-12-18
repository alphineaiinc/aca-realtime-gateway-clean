'use strict';
// Offline only. A real resolver, stream grant, call controller and STT adapter
// handle two utterances. The carrier and speech services are simulated.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const twilio = require('twilio');
const { PGlite } = require('@electric-sql/pglite');
const { isolated } = require('./helpers/isolated.cjs');
const { createTenantResolver } = require('../src/voice/tenantResolver');
const { createTwilioRouting } = require('../src/voice/twilioRouting');
const { getSession } = require('../src/voice/voiceSessionStore');

test('signed call interrupts greeting, repeats hours and ends without booking', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE TABLE master_tenants (id integer primary key, preferred_lang text, region text)');
  for (const migration of ['007_secure_voice_routing','008_voice_webhook_retries']) {
    await db.exec(readFileSync(join(__dirname, '../migrations', migration + '.sql'), 'utf8'));
  }
  const query = (sql, args) => db.query(sql, args);
  const resolve = createTenantResolver({ query });
  const env = {
    TWILIO_AUTH_TOKEN: 'local-fixture', TWILIO_ACCOUNT_SID: 'AC'+'1'.repeat(32),
    TWILIO_VOICE_WEBHOOK_URL: 'https://example.test/twilio/voice',
    TWILIO_STREAM_URL: 'wss://example.test/ws/twilio-stream'
  };
  const routing = createTwilioRouting({ query, resolve, env });
  const callSid = 'CA'+'2'.repeat(32), streamSid = 'MZ'+'3'.repeat(32);
  const body = { CallSid: callSid, AccountSid: env.TWILIO_ACCOUNT_SID, To: '+14165550129' };
  const headers = { 'x-twilio-signature': twilio.getExpectedTwilioSignature(
    env.TWILIO_AUTH_TOKEN, env.TWILIO_VOICE_WEBHOOK_URL, body) };
  const res = { status(code) { this.code=code; return this; }, type() { return this; },
    send(xml) { this.xml=xml; } };
  await routing.voiceWebhook({body,headers}, res);
  assert.equal(res.code,403);
  const schema = { cluster_id:'intake',version:1,slot_definitions:{request:{type:'string'}},
    intents:[{intent:'request',required_slots:['request'],optional_slots:[],confirmation_slots:['request']}],
    intake_profile:{required:['request'],optional:[],slotQuestions:{request:'What do you need?'}} };
  await db.exec("INSERT INTO master_tenants VALUES (28,'en-CA','CA')");
  await query("INSERT INTO voice_workflow_definitions VALUES ('intake',1,$1,true)", [JSON.stringify(schema)]);
  await db.exec("INSERT INTO tenant_workflow_configs VALUES (28,'intake',1,true)");
  await query('INSERT INTO tenant_phone_numbers VALUES ($1,28,true)', [body.To]);
  await routing.voiceWebhook({body,headers}, res);
  assert.equal(res.code,200);
  const routingToken = res.xml.match(/name="routingToken" value="([^"]+)"/)[1];
  const audio = new EventEmitter(), replies = [], events = [];
  let frames = 0;
  audio.destroy = () => audio.removeAllListeners();
  audio.write = () => {
    frames++;
    audio.emit('data',{speechEventType:'SPEECH_ACTIVITY_BEGIN'});
    const final = {results:[{isFinal:true,alternatives:[{transcript:'business hours'}]}]};
    audio.emit('data',final);
    audio.emit('data',final);
    audio.emit('data',{speechEventType:'SPEECH_ACTIVITY_END'});
    return true;
  };
  const stt = isolated('src/brain/utils/sttGoogle.js', {
    '@google-cloud/speech': { SpeechClient: class { streamingRecognize() { return audio; } } }
  });
  const controller = isolated('src/voice/sessionController.js', {
    './workflowExtractor': {}, './workflowReplyComposer': {}
  });
  const route = isolated('src/routes/twilio.js',{
    dotenv:{config(){}}, '../../retriever':{}, '../voice/sessionController':controller,
    '../voice/twilioRouting': {getRouting:()=>routing}, '../brain/utils/sttGoogle':stt,
    '../brain/utils/voiceProfileLoader': {getTenantVoiceProfile:async()=>null},
    '../../tts':{synthesizeSpeech:async text=>{replies.push(text);return Buffer.alloc(800,0xff);}}
  });
  const ws = Object.assign(new EventEmitter(), {readyState:1,
    send(data,done){events.push(JSON.parse(data).event);done?.();},
    close(){this.readyState=3;this.emit('close');}
  });
  t.after(()=>ws.close());
  await route.handleTwilioStream(ws,{});
  const deliver = data=>ws.listeners('message')[0](JSON.stringify({streamSid,...data}));
  await deliver({event:'start',start:{callSid,streamSid,accountSid:body.AccountSid,customParameters:{routingToken}}});
  assert.deepEqual(events,['media','mark']);
  const payload = Buffer.from(Array.from({length:160},(_,i)=>i%16<8?0x9e:0x1e)).toString('base64');
  for (let i=1;i<=2;i++) {
    await deliver({event:'media',media:{payload}});
    const deadline = Date.now()+1800;
    while(events.length < 2+3*i && Date.now()<deadline) await new Promise(r=>setTimeout(r,10));
    assert.equal(frames,i);
    assert.deepEqual(events.slice(-3),['clear','media','mark']);
    assert.equal(replies.length,i+1);
    assert.match(replies[i],/verified hours/i);
    assert.equal(getSession(callSid).tenantId,28);
    assert.deepEqual(Object.keys(getSession(callSid).slots),[]);
  }
  await deliver({event:'stop'});
  assert.equal(getSession(callSid),undefined);
});
