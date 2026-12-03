const test=require('node:test'),assert=require('node:assert/strict');
const {bindCommercialEvaluation}=require('../src/brain/commercialBinding');
const scope={tenantId:7,period:'2026-12',currency:'CAD'};
const claims={purpose:'verified_business',tenant_id:7,sub:'synthetic@example.invalid'};
function setup(c=claims,rows=[{tenant_id:7}]){let reads=0;return {b:bindCommercialEvaluation({verifyBusinessToken:async(token,opts)=>{assert.equal(token,'synthetic');assert.equal(opts.audience,'aca-business');return c},query:async(sql,args)=>{assert.match(sql,/is_active/);assert.deepEqual(args,[c.sub,c.tenant_id]);return {rows}},fixtureStore:{readEvidence:async s=>{reads++;assert.deepEqual(s,scope);return {...scope,evaluationOnly:true,closed:false,closure:null,receipt:null}}}}),reads:()=>reads};}
test('verified membership binds fixture status',async()=>{const f=setup();const r=await f.b.status('synthetic',scope);assert.equal(r.closureDigest,null);assert.equal(r.paymentAuthorized,false);assert.equal(f.reads(),1)});
test('inactive or mismatched membership denies before store',async()=>{for(const rows of [[],[{tenant_id:8}],[{tenant_id:7},{tenant_id:7}]]){const f=setup(claims,rows);await assert.rejects(f.b.status('synthetic',scope),/DENIED/);assert.equal(f.reads(),0)}});
test('wrong purpose and foreign scope deny',async()=>{const f=setup({...claims,purpose:'demo'});await assert.rejects(f.b.status('synthetic',scope),/DENIED/);const g=setup();await assert.rejects(g.b.status('synthetic',{...scope,tenantId:8}),/DENIED/);assert.equal(g.reads(),0)});
