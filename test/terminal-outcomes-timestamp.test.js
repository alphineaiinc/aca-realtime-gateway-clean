'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {measureTerminalOutcomes} = require('../src/analytics/terminalOutcomes');
const hash = s => createHash('sha256').update(s).digest('hex');
test('native Date timestamps preserve subsecond dispatch ordering', async () => {
  const tenantId=1, id='00000000-0000-4000-8000-000000000001', callSid='CA'+'1'.repeat(32), operation='cancel';
  const p={receiptContextVersion:2,id,tenantId,callSid,operation,intent:'cancel',workflowId:'fixture',workflowVersion:1,detailsHash:hash('details'),providerBinding:hash('provider')};
  p.idempotencyKey=hash(JSON.stringify([tenantId,callSid,operation]));
  p.requestHash=hash(JSON.stringify([2,tenantId,callSid,operation,p.intent,p.workflowId,1,p.detailsHash,null,null,null]));
  const row={terminal_in_period:true,id,tenant_id:tenantId,call_sid:callSid,operation,workflow_id:p.workflowId,workflow_version:1,idempotency_key:p.idempotencyKey,request_hash:p.requestHash,provider_binding:p.providerBinding,payload:JSON.stringify(p),receipt:{tenantId,operation,idempotencyKey:p.idempotencyKey,requestHash:p.requestHash,receiptId:'fixture-1',status:'cancelled'},created_at:new Date('2026-11-01T00:00:00.900Z'),dispatch_claimed_at:new Date('2026-11-01T00:00:00.800Z'),resolved_at:new Date('2026-11-01T00:00:00.950Z')};
  const outcome=await measureTerminalOutcomes({query:async()=>({rows:[row]})},{tenantId,start:new Date('2026-11-01T00:00:00Z'),end:new Date('2026-12-01T00:00:00Z')});
  assert.deepEqual(outcome.operations.cancel,{success:0,rejected:0,unknown:1});
});
