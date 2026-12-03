"use strict";
// Unmounted boundary. No runtime or payment authority is issued.
function createInactiveCommercialBoundary({verifyPrincipal,readEvaluationStatus}) {
  if(typeof verifyPrincipal!=="function" || typeof readEvaluationStatus!=="function") throw Error("INVALID_DEPENDENCIES");
  return Object.freeze({async status(principal,scope){
    if(!scope || Object.getPrototypeOf(scope)!==Object.prototype || Reflect.ownKeys(scope).length!==3 || !["tenantId","period","currency"].every(k=>Object.hasOwn(Object.getOwnPropertyDescriptor(scope,k)||{},"value"))) throw Error("INVALID_SCOPE");
    const {tenantId,period,currency}=scope;
    if(!Number.isSafeInteger(tenantId)||tenantId<1||typeof period!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)||! ["CAD","USD"].includes(currency)) throw Error("INVALID_SCOPE");
    const bound=Object.freeze({tenantId,period,currency});
    const identity=await verifyPrincipal(principal);
    if(!identity || identity.tenantId!==tenantId || identity.commercialEvaluationRead!==true) throw Error("DENIED");
    const result=await readEvaluationStatus(bound);
    if(!result || result.tenantId!==tenantId || result.period!==period || result.currency!==currency || result.evaluationOnly!==true || typeof result.closed!=="boolean" || (result.closed ? typeof result.closureDigest!=="string" || !/^[a-f0-9]{64}$/.test(result.closureDigest) : result.closureDigest!==null)) throw Error("INVALID_EVIDENCE");
    return Object.freeze({...bound,closed:result.closed,closureDigest:result.closureDigest,evaluationOnly:true,paymentAuthorized:false,entitlementsGranted:false,operationalAcceptance:"hold"});
  }});
}
module.exports={createInactiveCommercialBoundary};
