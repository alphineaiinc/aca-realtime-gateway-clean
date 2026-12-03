const test=require('node:test'),assert=require('node:assert/strict');
const {bindCommercialEvaluation}=require('../src/brain/commercialBinding');
const scope={tenantId:7,period:'2026-12',currency:'CAD'};
function setup(change){let active=true,subject='a@example.invalid',checks=0;const b=bindCommercialEvaluation({verifyBusinessToken:async()=>({purpose:'verified_business',tenant_id:7,sub:subject}),query:async()=>{checks++;return {rows:active?[{tenant_id:7}]:[]}},fixtureStore:{readEvidence:async()=>{await Promise.resolve();if(change==='revoke')active=false;if(change==='subject')subject='b@example.invalid';return {...scope,closed:false,evaluationOnly:true,receipt:null,closure:null}}}});return {b,checks:()=>checks};}
test('revocation during evidence read denies release',async()=>{const f=setup('revoke');await assert.rejects(f.b.status('synthetic',scope),/DENIED/);assert.equal(f.checks(),2)});
test('subject change during evidence read denies release',async()=>{const f=setup('subject');await assert.rejects(f.b.status('synthetic',scope),/DENIED/)});
test('stable authorization permits evaluation only',async()=>{const f=setup();const r=await f.b.status('synthetic',scope);assert.equal(r.paymentAuthorized,false);assert.equal(f.checks(),2)});
