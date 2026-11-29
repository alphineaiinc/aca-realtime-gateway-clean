'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {prepareExactPublicationEvidence}=require('../src/automation/engineeringTeam/exactPublicationEvidence');
const hash=(a,b)=>createHash(a).update(b).digest('hex');
function fixture(){
 const scope={product:'aca',repository:'example/repo',sha:'a'.repeat(40)};
 const payload={scope,operation:'github.write',mode:'draft-only',patchDigest:'b'.repeat(64),testDigest:'c'.repeat(64),reviewDigest:'d'.repeat(64)};
 const request={...payload,evidenceSha256:hash('sha256',JSON.stringify(payload)),executionAuthorized:false,requiresIndependentAcceptance:true};
 const treeSha='e'.repeat(40);
 const commitBytes=Buffer.from('tree '+treeSha+'\nparent '+scope.sha+'\nauthor Example <example@example.invalid> 0 +0000\ncommitter Example <example@example.invalid> 0 +0000\n\nfixture\n');
 const artifactBytes=Buffer.from('synthetic artifact');
 return {request,scope,treeSha,commitBytes,artifactBytes,artifactSha256:hash('sha256',artifactBytes),headSha:hash('sha1',Buffer.concat([Buffer.from('commit '+commitBytes.length+'\0'),commitBytes])),headBranch:'aca-agent-draft-0123456789abcdef'};
}
test('exact evidence never authorizes execution',()=>{const x=prepareExactPublicationEvidence(fixture());assert.equal(x.executionAuthorized,false);assert.equal(x.requiresIndependentAcceptance,true);assert.equal(Object.isFrozen(x),true);});
test('reject altered artifact',()=>{const f=fixture();f.artifactBytes[0]^=1;assert.throws(()=>prepareExactPublicationEvidence(f));});
test('reject altered commit',()=>{const f=fixture();f.commitBytes[0]^=1;assert.throws(()=>prepareExactPublicationEvidence(f));});
test('reject wrong tree',()=>{const f=fixture();f.treeSha='f'.repeat(40);assert.throws(()=>prepareExactPublicationEvidence(f));});
test('reject protected branch',()=>{const f=fixture();f.headBranch='main';assert.throws(()=>prepareExactPublicationEvidence(f));});
test('reject authorizing request',()=>{const f=fixture();f.request.executionAuthorized=true;assert.throws(()=>prepareExactPublicationEvidence(f));});
