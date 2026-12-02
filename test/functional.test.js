'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {measureTerminalOutcomes}=require('../src/analytics/terminalOutcomes');
const {planLanguageQualification}=require('../src/voice/languageQualification');
const {createHash}=require('node:crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
const start=new Date('2026-11-01Z'),end=new Date('2026-12-01Z');
function row(n,operation='cancel',status='cancelled'){
 const id=`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,callSid='CA'+String(n).padStart(32,'0'),detailsHash=hash('synthetic'),providerBinding=hash('synthetic-provider');
 const p={id,tenantId:1,callSid,operation,intent:'synthetic',workflowId:'synthetic',workflowVersion:1,detailsHash,providerBinding,receiptContextVersion:2};
 if(operation==='reschedule')p.schedule={instant:'2026-11-25T10:00:00.000Z',timeZone:'UTC'};
 if(operation==='book')p.quote={quoteId:'q1',amount:'5',currency:'USD',expiresAt:1796000000000,requestHash:hash('quote')};
 p.idempotencyKey=hash(JSON.stringify([1,callSid,operation]));p.requestHash=hash(JSON.stringify([2,1,callSid,operation,p.intent,p.workflowId,1,detailsHash,null,p.schedule?[p.schedule.instant,p.schedule.timeZone]:null,p.quote?[p.quote.quoteId,p.quote.amount,p.quote.currency,p.quote.expiresAt,p.quote.requestHash]:null]));
 const receipt={tenantId:1,operation,idempotencyKey:p.idempotencyKey,requestHash:p.requestHash,receiptId:'r'+n,status};if(p.schedule)receipt.schedule=p.schedule;if(p.quote)Object.assign(receipt,{quoteId:'q1',amount:'5',currency:'USD',bookingId:'b1'});
 return {id,tenant_id:1,call_sid:callSid,operation,workflow_id:p.workflowId,workflow_version:1,idempotency_key:p.idempotencyKey,request_hash:p.requestHash,provider_binding:providerBinding,payload:JSON.stringify(p),receipt,created_at:'2026-11-01T01:00:00Z',dispatch_claimed_at:'2026-11-01T02:00:00Z',resolved_at:'2026-11-01T03:00:00Z'};
}
const run=rows=>measureTerminalOutcomes({query:async(sql,args)=>{assert.match(sql,/tenant_id=\$1 AND created_at >= \$2 AND created_at < \$3/);assert.deepEqual(args,[1,start,end]);return {rows}}},{tenantId:1,start,end});
test('actual stored validator: successful operations and rejection',async()=>{const r=await run([row(1,'book','booked'),row(2),row(3,'reschedule','rescheduled'),row(4,'cancel','rejected')]);assert.deepEqual(r.operations,{book:{success:1,rejected:0,unknown:0},cancel:{success:1,rejected:1,unknown:0},reschedule:{success:1,rejected:0,unknown:0}})});
test('late, tampered, unresolved and legacy receipts unknown',async()=>{const a=row(1),b=row(2),c=row(3),d=row(4);a.resolved_at=end.toISOString();b.receipt.requestHash='bad';c.receipt=null;d.payload=JSON.stringify({...JSON.parse(d.payload),receiptContextVersion:1});assert.equal((await run([a,b,c,d])).operations.cancel.unknown,4)});
test('foreign, duplicated, out-of-period rows fail closed',async()=>{assert.equal(await run([{...row(1),tenant_id:2}]),null);assert.equal(await run([row(1),row(1)]),null);assert.equal(await run([{...row(1),created_at:end.toISOString()}]),null)});
test('storage unavailable is unknown, not zero',async()=>{assert.equal(await measureTerminalOutcomes({query:async()=>{throw Object.assign(Error(),{code:'42P01'})}},{tenantId:1,start,end}),null);assert.equal((await run([])).transactions,0)});
test('all registry entries enumerated without live admission',()=>{const plan=planLanguageQualification(), registry=require('../config/languageRegistry.json').languages;assert.deepEqual(plan.map(x=>x.tag),Object.keys(registry).sort());assert.ok(plan.every(x=>x.admission==='unchanged'&&x.qualification==='unverified'&&Object.values(x.checks).every(v=>v==='unverified')));assert.equal(plan.filter(x=>x.configured.recognition&&x.configured.synthesis).length,4);assert.equal(plan.find(x=>x.tag==='pcm-NG').evaluationOnly,true)});
