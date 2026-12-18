'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { isolated } = require('./helpers/isolated.cjs');

function recognize(t) {
  const source = new EventEmitter();
  source.destroy = () => source.removeAllListeners();
  const stt = isolated('src/brain/utils/sttGoogle.js', {
    '@google-cloud/speech': { SpeechClient: class {
      streamingRecognize() { return source; }
    } }
  });
  const finals = [], interim = [];
  const stream = stt.createStreamingTranscriber({
    onFinal: text => finals.push(text),
    onInterim: text => interim.push(text)
  });
  t.after(() => stream.destroy());
  return {
    finals, interim,
    activity: speechEventType => source.emit('data', { speechEventType }),
    result: (transcript, isFinal) => source.emit('data', {
      results: [{ alternatives: [{ transcript }], isFinal }]
    })
  };
}

test('repeated hours questions in separate speech events each reach the caller workflow once', t => {
  const r = recognize(t);
  for (const begin of ['SPEECH_ACTIVITY_BEGIN', 2]) {
    r.activity(begin);
    r.result('business hours', true);
    r.result('business hours', true);
    r.activity('SPEECH_ACTIVITY_END');
  }
  assert.deepEqual(r.finals, ['business hours', 'business hours']);
});

test('a new utterance can repeat an unfinished interim without duplicating it within a turn', t => {
  const r = recognize(t);
  for (let i = 0; i < 2; i++) {
    r.activity(2);
    r.result('can you hear', false);
    r.result('can you hear', false);
    r.activity(3);
  }
  assert.deepEqual(r.interim, ['can you hear', 'can you hear']);
});

test('an end event alone does not re-admit duplicate finals', t => {
  const r = recognize(t);
  r.result('hello', true);
  r.activity(3);
  r.result('hello', true);
  assert.deepEqual(r.finals, ['hello']);
});
