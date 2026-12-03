const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {validateEvidence}=require('../src/brain/commercialEvidence');
const s={tenantId:7,period:'2026-12',currency:'CAD'},d=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(scope=s){const events=[{...scope,eventId:'a'}],q={...scope,events,evaluationOnly:true,termsDigest:'a'.repeat(64),snapshotDigest:d({...scope,events})},receipt={payload:q,receiptDigest:d(q)},p={...scope,evaluationOnly:true,eventCount:1,termsDigest:q.termsDigest,snapshotDigest:q.snapshotDigest,receiptDigest:receipt.receiptDigest};return {...scope,evaluationOnly:true,closed:true,receipt,closure:{payload:p,closureDigest:d(p)}};}
test('bound receipt and closure accepted',()=>{const f=fixture();assert.equal(validateEvidence(s,f).closureDigest,f.closure.closureDigest)});
test('foreign evidence cannot be relabelled',()=>{assert.throws(()=>validateEvidence(s,{...fixture({...s,tenantId:8}),...s}),/INVALID_EVIDENCE/)});
test('corrupt receipt and closure denied',()=>{for(const key of ['receipt','closure']){const f=fixture();f[key].payload.termsDigest='bad';assert.throws(()=>validateEvidence(s,f),/INVALID_EVIDENCE/)}});
test('open evidence must be scoped and contain no closure',()=>{assert.equal(validateEvidence(s,{...s,evaluationOnly:true,closed:false,closure:null,receipt:null}).closureDigest,null);assert.throws(()=>validateEvidence(s,{...fixture(),closed:false}),/INVALID_EVIDENCE/)});
