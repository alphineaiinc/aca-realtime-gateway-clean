'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

// Exercise the full stream listener, resolver, controller, session store, and
// playback marks. All carrier, database and speech interfaces are offline.
let fixture;
const noop = () => {};
const doubles = {
  dotenv: { config: noop },
  express: { Router: () => ({ post: noop, all: noop }), urlencoded: noop },
  twilio: {}, ws: { OPEN: 1 }, '../../retriever': {},
  '../brain/utils/voiceProfileLoader': { getTenantVoiceProfile: async () => null },
  '../voice/twilioRouting': { getRouting: () => ({ consumeStart: async () => fixture.route }) },
  '../brain/utils/sttGoogle': {
    createStreamingTranscriber(callbacks) {
      fixture.stt = callbacks;
      return { writeAudio: frame => fixture.frames.push(frame), destroy: noop };
    }
  },
  '../../tts': { synthesizeSpeech: async text => {
    fixture.replies.push(text);
    return Buffer.alloc(800, 0xff);
  } },
  './clusterSchemaLoader': { validateWorkflowSchema: value => value },
  './workflowExtractor': {}, './workflowStateEngine': {}, './workflowReplyComposer': {}
};
function loadRoute() {
  const original = Module._load;
  try {
    Module._load = function (name, ...args) {
      return Object.hasOwn(doubles, name) ? doubles[name] : original.call(this, name, ...args);
    };
    return require('../src/routes/twilio');
  } finally {
    Module._load = original;
  }
}
const { handleTwilioStream } = loadRoute();
const { createTenantResolver } = require('../src/voice/tenantResolver');
const { getSession } = require('../src/voice/voiceSessionStore');

async function start(t) {
  const callSid = 'CAfixture', streamSid = 'MZfixture';
  const route = await createTenantResolver({
    query: async sql => ({ rows: [sql.includes('tenant_phone_numbers')
      ? { tenant_id: 31, is_active: true, preferred_lang: 'en-CA' }
      : { workflow_id: 'test', workflow_version: 1, is_active: true,
          definition_active: true, schema_json: { cluster_id: 'test', version: 1 } }] })
  })({ calledNumber: '+14165550131', callSid, accountSid: 'ACfixture' });
  const sent = [];
  fixture = { route, frames: [], replies: [], sent };
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    send(data, done) { sent.push(JSON.parse(data)); done?.(); },
    close() { this.readyState = 3; this.emit('close'); }
  });
  t.after(() => ws.close());
  await handleTwilioStream(ws, {});
  const deliver = event => ws.listeners('message')[0](JSON.stringify({ streamSid, ...event }));
  await deliver({ event: 'start', start: { callSid, streamSid } });
  assert.deepEqual(sent.map(f => f.event), ['media', 'mark']);
  return { ...fixture, deliver, session: getSession(callSid) };
}
function audio(bytes) {
  return { event: 'media', media: { payload: bytes.toString('base64') } };
}

test('the first voiced frame interrupting the greeting reaches recognition exactly once', async t => {
  const { deliver, frames, sent, stt, replies, session } = await start(t);
  await deliver(audio(Buffer.alloc(160, 0xff)));
  assert.equal(frames.length, 0);
  const voice = Buffer.from(Array.from({ length: 160 }, (_, i) => i % 16 < 8 ? 0x9e : 0x1e));
  await deliver(audio(voice));
  assert.equal(sent.filter(m => m.event === 'clear').length, 1);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], voice);
  stt.onFinal('what is your business hours');
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(replies.length, 2);
  assert.match(replies[1], /verified hours/i);
  assert.deepEqual(session.slots, {});
  assert.deepEqual(sent.map(m => m.event), ['media', 'mark', 'clear', 'media', 'mark']);
  await deliver(sent[1]);
  assert.equal(session.state, 'speaking');
  await deliver(sent[4]);
  assert.equal(session.state, 'awaiting_input');
});

test('a normal completion keeps the echo guard and stop ignores late speech', async t => {
  const { deliver, frames, sent, stt, replies } = await start(t);
  await deliver(sent[1]);
  await deliver(audio(Buffer.alloc(160, 0xff)));
  assert.equal(frames.length, 0);
  await deliver({ event: 'stop' });
  stt.onFinal('what are your hours');
  assert.equal(getSession('CAfixture'), undefined);
  assert.equal(replies.length, 1);
  assert.equal(sent.length, 2);
});
