'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateStartup}=require('../src/config/startup');
const fixture={OPENAI_API_KEY:'offline-only',DATABASE_URL:'postgres://tester@db.example.test/aca',JWT_SECRET:'local-only-canary-3928-unverified-value',PORT:'8080'};
const denied=(overrides,field)=>assert.throws(()=>validateStartup({...fixture,...overrides}),e=>e.message===field);
test('invalid hosted marker cannot silently bypass hosted checks',()=>{
 denied({RENDER:'TRUE',PORT:'0'},'RENDER');
 denied({RENDER:'false',RENDER_SERVICE_ID:'srv-example'},'RENDER');
});
test('both knowledge aliases are validated even when first is present',()=>{
 denied({KB_DB_URL:fixture.DATABASE_URL,KB_DATABASE_URL:'https://invalid.example.test'},'KB_DATABASE_URL');
});
test('conflicting valid knowledge aliases are rejected without exposing values',()=>{
 denied({KB_DB_URL:fixture.DATABASE_URL,KB_DATABASE_URL:'postgres://tester@other.example.test/aca'},'KB_DATABASE_URL');
});
test('hosted database connections cannot use plaintext loopback',()=>{
 denied({RENDER:'true',DATABASE_URL:'postgres://tester@127.0.0.1/aca'},'DATABASE_URL');
 denied({RENDER:'true',KB_DB_URL:'postgres://tester@127.0.0.1/aca?sslmode=disable'},'KB_DB_URL');
});
test('enabled Stripe API and JWT secrets cannot be identical',()=>{
 const key='sk_test_canary_12345678901234567890123456789';
 denied({JWT_SECRET:key,ACA_STRIPE_WEBHOOK_ENABLED:'true',ACA_STRIPE_WEBHOOK_MODE:'test',STRIPE_SECRET_KEY:key,STRIPE_WEBHOOK_SECRET:'whsec_canary_12345678901234567890123456789',ACA_STRIPE_PLATFORM_ACCOUNT:'acct_canary'},'STRIPE_SECRET_KEY');
});
test('local fixtures, identical aliases and strict TLS hosted configurations remain valid',()=>{
 assert.deepEqual(validateStartup({...fixture,DATABASE_URL:'postgres://tester@127.0.0.1/aca',PORT:'0'}),{port:0});
 assert.deepEqual(validateStartup({...fixture,RENDER:'true',KB_DB_URL:fixture.DATABASE_URL,KB_DATABASE_URL:fixture.DATABASE_URL}),{port:8080});
});
