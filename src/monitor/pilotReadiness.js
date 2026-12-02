"use strict";
// Pure readiness gate; no credentials, network calls or activation.
const REQUIRED = Object.freeze(["verifiedRouting","tenantIsolation","voiceConfirmation","knowledgeIsolation","recipientVerification","deliveryReconciliation","adminAccess","monitoring","rollback","stagingAcceptance"]);
function evaluatePilotReadiness(evidence) {
  // Inspect own data assertions without executing accessors. This remains a
  // checklist, not a proof of evidence provenance or operational acceptance.
  let descriptors;
  try {
    if (!evidence || typeof evidence !== "object" || require("node:util").types.isProxy(evidence)) throw Error("INVALID_EVIDENCE");
    descriptors=Object.getOwnPropertyDescriptors(evidence);
  } catch {
    return {ready:false,missing:[...REQUIRED],activationAuthorized:false};
  }
  const missing=REQUIRED.filter(key=>!Object.hasOwn(descriptors,key)||!Object.hasOwn(descriptors[key],"value")||descriptors[key].value!==true);
  return {ready:missing.length===0,missing,activationAuthorized:false};
}
module.exports={REQUIRED,evaluatePilotReadiness};
