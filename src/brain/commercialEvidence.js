'use strict';
const {createHash}=require('node:crypto');
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function validateEvidence(scope,record){
 const fail=()=>{throw Error('INVALID_EVIDENCE')};
 const same=x=>x&&x.tenantId===scope.tenantId&&x.period===scope.period&&x.currency===scope.currency;
 if(!same(record)||record.evaluationOnly!==true||typeof record.closed!=='boolean')fail();
 if(!record.closed){if(record.closure!==null||record.receipt!==null)fail();return Object.freeze({...scope,closed:false,closureDigest:null,evaluationOnly:true});}
 const c=record.closure,r=record.receipt,p=c?.payload,q=r?.payload;
 if(!same(p)||!same(q)||p.evaluationOnly!==true||q.evaluationOnly!==true||digest(p)!==c.closureDigest||digest(q)!==r.receiptDigest||p.receiptDigest!==r.receiptDigest||p.termsDigest!==q.termsDigest||p.snapshotDigest!==q.snapshotDigest||!Array.isArray(q.events)||p.eventCount!==q.events.length||q.events.some(e=>!same(e))||digest({tenantId:scope.tenantId,period:scope.period,currency:scope.currency,events:q.events})!==q.snapshotDigest)fail();
 return Object.freeze({...scope,closed:true,closureDigest:c.closureDigest,evaluationOnly:true});
}
module.exports={validateEvidence};
