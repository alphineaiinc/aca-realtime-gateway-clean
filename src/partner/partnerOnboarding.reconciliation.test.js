"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {generateKeyPairSync,createHash,sign} = require("node:crypto");
const {createInactiveOnboarding,grantBytes} = require("./partnerOnboarding");
function fixture(mode) {
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  const bytes=Buffer.from("synthetic only"), digest=createHash("sha256").update(bytes).digest("hex");
  const grant={id:"a".repeat(32),tenantId:7,subject:"fixture@example.test",kind:"reseller",agreementVersion:"1",agreementDigest:digest,expiresAt:2000};
  const calls=[], releases=[];
  const client={async query(sql,args){
    calls.push([sql,args]);
    if(sql==="COMMIT") throw Error("synthetic lost acknowledgment");
    if(sql.startsWith("INSERT")) return {rows:[{registration_id:"7",status:"inactive"}]};
    return {rows:[{}]};
  },release(v){releases.push(v);}};
  const pool={connect:async()=>client,async query(sql,args){
    calls.push([sql,args]);
    if(mode==="unavailable") throw Error("synthetic unavailable");
    return {rows:mode==="confirmed"?[{registration_id:"7",status:"inactive"}]:[]};
  }};
  const register=createInactiveOnboarding({pool,verifyBusinessToken:async()=>({purpose:"verified_business",sub:grant.subject,tenant_id:7,exp:2000}),ownerPublicKey:publicKey.export({type:"spki",format:"pem"}),adoptedAgreement:{bytes,digest,version:"1"}});
  return {register,calls,releases,input:{businessToken:"synthetic",grant,signature:sign(null,grantBytes(grant),privateKey).toString("hex"),acceptance:{accepted:true,version:"1",digest}}};
}
for(const mode of ["confirmed","absent","unavailable"]) test("ambiguous commit: "+mode,async()=>{
  const f=fixture(mode);
  if(mode==="confirmed") assert.deepEqual(await f.register(f.input),{registrationId:"7",status:"inactive"});
  else await assert.rejects(f.register(f.input),{code:"PARTNER_ONBOARDING_OUTCOME_UNKNOWN"});
  assert.deepEqual(f.releases,[true]);
  assert.equal(f.calls.filter(([s])=>s.startsWith("INSERT")).length,1);
  assert.equal(f.calls.filter(([s])=>s==="ROLLBACK").length,0);
  const [sql,args]=f.calls.at(-1);
  assert.match(sql,/a\.grant_digest=\$7/);
  assert.deepEqual(args.slice(0,6),[f.input.grant.id,7,f.input.grant.subject,"reseller","1",f.input.grant.agreementDigest]);
  assert.equal(f.calls.find(([s])=>s.startsWith("UPDATE"))[1][3],900);
});
