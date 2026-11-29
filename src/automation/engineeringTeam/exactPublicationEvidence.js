'use strict';
const {createHash}=require('node:crypto');
const {validatePublicationRequest}=require('./publicationRequest');
const {publicationBinding}=require('./publicationReservation');
const hex=(x,n)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
const hash=(algorithm,bytes)=>createHash(algorithm).update(bytes).digest('hex');
// Offline evidence only. No transport, credentials, filesystem or admission.
function prepareExactPublicationEvidence({request,scope,headBranch,commitBytes,artifactBytes,artifactSha256,headSha,treeSha}={}){
 const req=validatePublicationRequest(request,scope);
 if(!Buffer.isBuffer(commitBytes)||commitBytes.length>65536||!Buffer.isBuffer(artifactBytes)||artifactBytes.length>16*1024*1024||!hex(artifactSha256,64)||!hex(headSha,40)||!hex(treeSha,40))throw Error('Exact evidence denied');
 const raw=Buffer.from(commitBytes);
 if(hash('sha256',artifactBytes)!==artifactSha256||hash('sha1',Buffer.concat([Buffer.from('commit '+raw.length+'\0'),raw]))!==headSha)throw Error('Object digest mismatch');
 const separator=raw.indexOf(Buffer.from('\n\n'));
 if(separator<0)throw Error('Commit header denied');
 const lines=raw.subarray(0,separator).toString('utf8').split('\n');
 const parents=lines.filter(x=>x.startsWith('parent '));
 const trees=lines.filter(x=>x.startsWith('tree '));
 if(parents.length!==1||parents[0]!=='parent '+req.scope.sha||trees.length!==1||trees[0]!=='tree '+treeSha)throw Error('Commit ancestry denied');
 const binding=publicationBinding({evidenceSha256:req.evidenceSha256,repository:req.scope.repository,baseBranch:'main',headBranch,headSha});
 const evidence={binding,product:req.scope.product,repository:req.scope.repository,baseSha:req.scope.sha,headSha,treeSha,headBranch,artifactSha256,requestDigest:req.evidenceSha256};
 return Object.freeze({...evidence,exactEvidenceSha256:hash('sha256',JSON.stringify(evidence)),executionAuthorized:false,requiresIndependentAcceptance:true});
}
module.exports={prepareExactPublicationEvidence};
