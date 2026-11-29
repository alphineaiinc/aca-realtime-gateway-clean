"use strict";
const {isValidatedRoutingContext}=require("./tenantResolver");
const {createSchedulingBoundary}=require("./schedulingBoundary");
// Server-side composition only. Registry has no mutable registration API,
// no caller-controlled adapter identifiers and no provider mutation methods.
function createSchedulingRegistry(entries=[]){
 const registry=new Map();
 for(const entry of entries){
  if(!entry||!Number.isSafeInteger(entry.tenantId)||entry.tenantId<1||
     typeof entry.workflowId!=="string"||!Number.isSafeInteger(entry.workflowVersion)||entry.workflowVersion<1||
     typeof entry.lookupAvailability!=="function")throw Error("INVALID_ADAPTER_REGISTRATION");
  const key=JSON.stringify([entry.tenantId,entry.workflowId,entry.workflowVersion]);
  if(registry.has(key))throw Error("DUPLICATE_ADAPTER_REGISTRATION");
  registry.set(key,entry.lookupAvailability);
 }
 return Object.freeze({evaluate:async(context,intent,slots)=>{
  if(!isValidatedRoutingContext(context))throw Error("INVALID_REQUEST_CONTEXT");
  const lookupAvailability=registry.get(JSON.stringify([context.tenantId,context.clusterId,context.workflowVersion]));
  return createSchedulingBoundary({lookupAvailability})(context,intent,slots);
 }});
}
// No provider is enabled in the frozen default composition.
const defaultRegistry=createSchedulingRegistry();
module.exports={createSchedulingRegistry,defaultRegistry};
