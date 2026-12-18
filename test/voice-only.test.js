'use strict';
// Isolated Render qualification branch only. No change to application files.
// Exercise the shared entry point with the same signed audio test and a
// disposable database. The public process still serves health only.
const {spawnSync} = require('node:child_process');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {join}=require('node:path');
const root=join(__dirname,'..');
test('shared startup, account guards and signed audio', {timeout:100000}, () => {
  const run=spawnSync(process.execPath,['--test','--test-force-exit','--test-reporter=spec','--test-concurrency=1',
    'test/ohio-account-guard.test.js','test/shared-rehearsal.cjs'],{
      cwd:root, encoding:'utf8', timeout:90000, maxBuffer:4*1024*1024,
      env:{PATH:process.env.PATH,PORT:'0',NODE_ENV:'production',NODE_OPTIONS:'--no-warnings',
      DATABASE_URL:'postgresql://fixture@127.0.0.1:1/fixture',OPENAI_API_KEY:'offline-fixture',
      JWT_SECRET:'offline-only',TENANT_JWT_SECRET:'offline-only-tenant',
      STRIPE_SECRET_KEY:'sk_test_offline',STRIPE_WEBHOOK_SECRET:'whsec_offline',
      TWILIO_AUTH_TOKEN:'fixture',TWILIO_ACCOUNT_SID:'AC'+'1'.repeat(32),
      TWILIO_VOICE_WEBHOOK_URL:'https://example.test/twilio/voice',
      TWILIO_STREAM_URL:'wss://example.test/ws/twilio-stream',TTS_PROVIDER:'openai'}
    });
  for (const line of [run.stdout,run.stderr].join('\n').split('\n')) {
    if (/^(?:\s*[✔✖ℹ]|SHARED_|VERIFIED_SPEECH_|\s*(?:AssertionError|ReferenceError|TypeError|Error:|SyntaxError|at .*shared-rehearsal|[0-9]+ !== [0-9]+))/.test(line))
      console.log(line.slice(0,160));
  }
  assert.equal(run.status,0);
  assert.match(run.stdout,/SHARED_VOICE_COMPLETE/);
  assert.match(run.stdout,/SHARED_ACCOUNT_GUARD_OK/);
});
