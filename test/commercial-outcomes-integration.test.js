'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const {createHash}=require('node:crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
// Stub only pilot configuration status; actual commercial, metering, locale and receipt modules.
const file=path.join(__dirname,'../src/analytics/commercialReadiness.js');
const actual=createRequire(file), mod={exports:{}};
vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,exports:mod.exports,Date,require:key=>key==='../security/pilotReadiness'?{status:async()=>({status:'verified',verificationStale:false})}:actual(key)},{filename:file});
const {measureExpansionReadiness}=mod.exports;
const options={tenantId:7,country:'CA',month:'2026-11',rawConfig:'{}'};
function row(){
 const tenantId=7,id='00000000-0000-4000-8000-000000000007',callSid='CA'+'7'.repeat(32),operation='cancel';
 const p={receiptContextVersion:2,id,tenantId,callSid,operation,intent:'cancel',workflowId:'fixture',workflowVersion:1,detailsHash:hash('details'),providerBinding:hash('provider')};
 p.idempotencyKey=hash(JSON.stringify([tenantId,callSid,operation]));
 p.requestHash=hash(JSON.stringify([2,tenantId,callSid,operation,p.intent,p.workflowId,1,p.detailsHash,null,null,null]));
 return {id,tenant_id:tenantId,call_sid:callSid,operation,workflow_id:p.workflowId,workflow_version:1,idempotency_key:p.idempotencyKey,request_hash:p.requestHash,provider_binding:p.providerBinding,payload:JSON.stringify(p),receipt:{tenantId,operation,idempotencyKey:p.idempotencyKey,requestHash:p.requestHash,receiptId:'fixture-7',status:'cancelled'},created_at:new Date('2026-11-01T00:00:00.100Z'),dispatch_claimed_at:new Date('2026-11-01T00:00:00.200Z'),resolved_at:new Date('2026-11-01T00:00:00.300Z')};
}
function pool(journal,region='CA') {return {query:async(sql,args)=>{
 assert.match(sql,/^SELECT /);assert.equal(args[0],7);
 if(sql.includes('master_tenants'))return {rows:[{region,preferred_lang:'en-CA'}]};
 if(sql.includes('aca_scheduling_transactions')){
  assert.deepEqual(args,[7,new Date('2026-11-01T00:00:00Z'),new Date('2026-12-01T00:00:00Z')]);
  assert.match(sql,/dispatch_claimed_at/);return journal();
 }
 throw Error('UNEXPECTED_QUERY');
}};}
test('expansion projection includes validated transaction evidence without pilot or dispatch promotion',async()=>{
 const r=await measureExpansionReadiness(pool(()=>({rows:[row()]})),options);
 assert.equal(r.terminalSchedulingOutcomes.transactions,1);
 assert.equal(r.terminalSchedulingOutcomes.operations.cancel.success,1);
 assert.equal(r.evidence.pilotPerformance,'unknown');assert.equal(r.dispatchAuthority,'not_authorized');assert.equal(r.operationalAcceptance,'hold');assert.equal(r.totalOperatingCostMicros,null);
});
test('missing journal column remains unavailable and foreign region never reads journal',async()=>{
 const r=await measureExpansionReadiness(pool(()=>{throw Object.assign(Error('missing column'),{code:'42703'});}),options);
 assert.equal(r.terminalSchedulingOutcomes,null);assert.equal(r.evidence.pilotPerformance,'unknown');
 assert.equal(await measureExpansionReadiness(pool(()=>{throw Error('unexpected journal read');},'NG'),options),null);
});
