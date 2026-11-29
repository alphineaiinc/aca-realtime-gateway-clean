"use strict";
const {isValidatedRoutingContext}=require("./tenantResolver");
const {resolveSchedule}=require("./scheduleTimePolicy");
// Availability adapter is trusted server code, never caller supplied. No booking
// mutation is performed: cancellation/reschedule remain staff-reviewed requests.
function createSchedulingBoundary({lookupAvailability,now=Date.now}={}){
 return async function evaluate(context,intent,slots){
  if(!isValidatedRoutingContext(context))throw Error("INVALID_REQUEST_CONTEXT");
  const config=context.schema.scheduling;
  const action=config&&Object.hasOwn(config.intents,intent)?config.intents[intent]:null;
  if(!action)return {status:"request_only"};
  const schedule=action==="cancel_request"?null:resolveSchedule({date:slots?.date,time:slots?.time,timeZone:config.timeZone,now:now()});
  if(action!=="cancel_request"&&!schedule)return {status:"clarify_schedule"};
  if(action==="cancel_request"||action==="reschedule_request"){
   const ref=slots?.booking_reference;
   if(typeof ref!=="string"||!ref.trim()||ref.length>128)return {status:"clarify_reference"};
   return {status:"staff_review",action};
  }
  if(typeof lookupAvailability!=="function")return {status:"unverified"};
  const input=Object.freeze({tenantId:context.tenantId,workflowVersion:context.workflowVersion,intent,instant:schedule.instant,timeZone:schedule.timeZone});
  try{
   const result=await lookupAvailability(input);
   if(!result||result.tenantId!==input.tenantId||result.instant!==input.instant||result.intent!==intent||result.workflowVersion!==input.workflowVersion||
      !Number.isSafeInteger(result.expiresAt)||result.expiresAt<=now()||!["available","unavailable"].includes(result.status))return {status:"unverified"};
   return {status:result.status};
  }catch{return {status:"unverified"};}
 };
}
module.exports={createSchedulingBoundary};
