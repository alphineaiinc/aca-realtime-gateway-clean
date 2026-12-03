const test=require('node:test'),assert=require('node:assert/strict'),{createHmac,timingSafeEqual,randomBytes}=require('node:crypto');
const {bindCommercialEvaluation}=require('../src/brain/commercialBinding');
const s={tenantId:7,period:'2026-12',currency:'CAD'},key=randomBytes(32),now=1000;
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
function token(exp=1001,k=key){const body=encode({alg:'HS256',typ:'JWT'})+'.'+encode({iss:'alphine-ai',aud:'aca-business',purpose:'verified_business',tenant_id:7,sub:'test@example.invalid',exp});return body+'.'+createHmac('sha256',k).update(body).digest('base64url');}
// Synthetic verifier only; not a production JWT implementation.
function verify(t,o){const [h,p,sig]=t.split('.'),a=Buffer.from(sig,'base64url'),b=createHmac('sha256',key).update(h+'.'+p).digest();if(a.length!==b.length||!timingSafeEqual(a,b))throw Error('SIGNATURE');const c=JSON.parse(Buffer.from(p,'base64url'));if(!o.algorithms.includes(JSON.parse(Buffer.from(h,'base64url')).alg)||c.iss!==o.issuer||c.aud!==o.audience||c.exp<=now)throw Error('CLAIMS');return c;}
function setup(){let active=true,reads=0,record={...s,evaluationOnly:true,closed:false,closure:null,receipt:null};return {b:bindCommercialEvaluation({verifyBusinessToken:verify,query:async()=>({rows:active?[{tenant_id:7}]:[]}),fixtureStore:{readEvidence:async()=>{reads++;return record}}}),revoke:()=>active=false,foreign:()=>record={...record,tenantId:8},reads:()=>reads};}
test('signed synthetic JWT permits scoped open evidence only',async()=>{const f=setup();const r=await f.b.status(token(),s);assert.equal(r.paymentAuthorized,false);assert.equal(r.entitlementsGranted,false);assert.equal(r.closed,false)});
test('forged signature denied before evidence access',async()=>{const f=setup();await assert.rejects(f.b.status(token(1001,randomBytes(32)),s),/SIGNATURE/);assert.equal(f.reads(),0)});
test('expired signature-valid token denied',async()=>{const f=setup();await assert.rejects(f.b.status(token(now),s),/CLAIMS/);assert.equal(f.reads(),0)});
test('revoked membership denies subsequent request',async()=>{const f=setup(),t=token();await f.b.status(t,s);f.revoke();await assert.rejects(f.b.status(t,s),/DENIED/);assert.equal(f.reads(),1)});
test('foreign persisted scope denied rather than relabelled',async()=>{const f=setup();f.foreign();await assert.rejects(f.b.status(token(),s),/INVALID_EVIDENCE/)});
