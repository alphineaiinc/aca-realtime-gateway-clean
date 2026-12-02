'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {validateStartup}=require('../src/config/startup');
const candidate='a'.repeat(40), rollback='b'.repeat(40);
const fixture={RENDER:'true',OPENAI_API_KEY:'offline-only',DATABASE_URL:'postgres://tester@db.example.test/aca',JWT_SECRET:'local-only-canary-3928-unverified-value',PORT:'8080'};
const denied=(overrides,field)=>assert.throws(()=>validateStartup({...fixture,...overrides}),e=>e.message===field);
test('malformed Stripe enablement cannot silently become inactive',()=>{
 denied({ACA_STRIPE_WEBHOOK_ENABLED:'TRUE'},'ACA_STRIPE_WEBHOOK_ENABLED');
 denied({ACA_STRIPE_WEBHOOK_ENABLED:' true '},'ACA_STRIPE_WEBHOOK_ENABLED');
});
test('malformed supplied hosted revision is rejected',()=>{
 denied({RENDER_GIT_COMMIT:'latest'},'RENDER_GIT_COMMIT');
 denied({RENDER_GIT_COMMIT:'a'.repeat(39)},'RENDER_GIT_COMMIT');
});
test('an explicit expected revision requires exact observed revision',()=>{
 denied({ACA_EXPECTED_RUNTIME_COMMIT:candidate},'RENDER_GIT_COMMIT');
 denied({ACA_EXPECTED_RUNTIME_COMMIT:candidate,RENDER_GIT_COMMIT:rollback},'RENDER_GIT_COMMIT');
 denied({ACA_EXPECTED_RUNTIME_COMMIT:'main',RENDER_GIT_COMMIT:candidate},'ACA_EXPECTED_RUNTIME_COMMIT');
});
test('candidate and rollback startup each accept only their own explicit pin',()=>{
 assert.deepEqual(validateStartup({...fixture,ACA_EXPECTED_RUNTIME_COMMIT:candidate,RENDER_GIT_COMMIT:candidate}),{port:8080});
 assert.deepEqual(validateStartup({...fixture,ACA_EXPECTED_RUNTIME_COMMIT:rollback,RENDER_GIT_COMMIT:rollback}),{port:8080});
 denied({ACA_EXPECTED_RUNTIME_COMMIT:rollback,RENDER_GIT_COMMIT:candidate},'RENDER_GIT_COMMIT');
});
test('existing unpinned inactive configuration remains compatible',()=>{
 assert.deepEqual(validateStartup({...fixture,ACA_STRIPE_WEBHOOK_ENABLED:'false'}),{port:8080});
 assert.deepEqual(validateStartup({...fixture,RENDER:'false',PORT:'0'}),{port:0});
});
