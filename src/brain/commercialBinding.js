"use strict";
const {createInactiveCommercialBoundary}=require('./inactiveCommercialBoundary');
const {validateEvidence}=require('./commercialEvidence');
// Unmounted composition. Trusted verifier and fixture store supplied by host.
function bindCommercialEvaluation({verifyBusinessToken,query,fixtureStore}) {
 if(typeof verifyBusinessToken!== 'function'||typeof query!=='function'||typeof fixtureStore?.readEvidence!=='function') throw Error('INVALID_DEPENDENCIES');
 async function authenticate(token){
  if(typeof token!=='string'||!token.length) throw Error('DENIED');
  const c=await verifyBusinessToken(token,{algorithms:['HS256'],issuer:'alphine-ai',audience:'aca-business'});
  if(c?.purpose!=='verified_business'||!Number.isSafeInteger(c.tenant_id)||c.tenant_id<1||typeof c.sub!=='string'||!c.sub) throw Error('DENIED');
  const tenantId=c.tenant_id, subject=c.sub;
  const {rows}=await query('SELECT tenant_id FROM public.aca_business_identities WHERE email=$1 AND tenant_id=$2 AND is_active',[subject,tenantId]);
  if(rows.length!==1||String(rows[0].tenant_id)!==String(tenantId)) throw Error('DENIED');
  return {tenantId,subject,commercialEvaluationRead:true};
 }
 return Object.freeze({async status(token,scope){
  let initial;
  const boundary=createInactiveCommercialBoundary({verifyPrincipal:async t=>{initial=await authenticate(t);return initial;},readEvaluationStatus:async s=>validateEvidence(s,await fixtureStore.readEvidence(s))});
  const result=await boundary.status(token,scope);
  const current=await authenticate(token);
  if(current.tenantId!==initial.tenantId||current.subject!==initial.subject) throw Error("DENIED");
  return result;
 }});
}
module.exports={bindCommercialEvaluation};
