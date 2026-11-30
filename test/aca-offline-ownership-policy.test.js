const test=require("node:test"),assert=require("node:assert/strict"),{createHash}=require("node:crypto");
const {evaluateOwnership,issueIdentity}=require("../src/auth/offlineOwnershipPolicy");
const digest=createHash("sha256").update("synthetic agreement").digest("hex");
const fixture=()=>({now:10,identity:{tenantId:1,subject:"fixture"},approval:{tenantId:1,subject:"fixture",revoked:false,expiresAt:20,agreementDigest:digest,agreementVersion:"v1"},agreement:{adopted:true,version:"v1",text:"synthetic agreement",digest},acceptance:{tenantId:1,subject:"fixture",explicit:true,version:"v1",digest}});
test("offline binding never enables issuance",()=>{assert.deepEqual(evaluateOwnership(fixture()),{eligible:true,issuanceEnabled:false});assert.equal(issueIdentity().issued,false);});
test("cross tenant, revoked, expired, unadopted and altered agreements deny",()=>{for(const mutate of [x=>x.identity.tenantId=2,x=>x.approval.revoked=true,x=>x.now=20,x=>x.agreement.adopted=false,x=>x.agreement.text="changed",x=>x.acceptance.explicit=false,x=>x.acceptance.subject="other"]){const x=fixture();mutate(x);assert.equal(evaluateOwnership(x).eligible,false);}});
