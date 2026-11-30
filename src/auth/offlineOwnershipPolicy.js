"use strict";
const {createHash}=require("node:crypto");
// Pure offline validation only. No issuer, database writer or activation path.
function evaluateOwnership({identity,approval,agreement,acceptance,now}={}){
 const deny=()=>Object.freeze({eligible:false,issuanceEnabled:false});
 if(!Number.isSafeInteger(now)||!identity||!approval||!agreement||!acceptance)return deny();
 if(!Number.isSafeInteger(identity.tenantId)||identity.tenantId<1||typeof identity.subject!=="string"||!identity.subject.trim())return deny();
 if(approval.tenantId!==identity.tenantId||approval.subject!==identity.subject||approval.revoked!==false||!Number.isSafeInteger(approval.expiresAt)||approval.expiresAt<=now)return deny();
 if(agreement.adopted!==true||typeof agreement.version!=="string"||!agreement.version.trim()||typeof agreement.text!=="string"||!agreement.text.trim())return deny();
 const digest=createHash("sha256").update(agreement.text,"utf8").digest("hex");
 if(agreement.digest!==digest||approval.agreementDigest!==digest||approval.agreementVersion!==agreement.version||acceptance.digest!==digest||acceptance.version!==agreement.version||acceptance.tenantId!==identity.tenantId||acceptance.subject!==identity.subject||acceptance.explicit!==true)return deny();
 return Object.freeze({eligible:true,issuanceEnabled:false});
}
function issueIdentity(){return Object.freeze({issued:false,error:"issuance_disabled"});}
module.exports={evaluateOwnership,issueIdentity};
