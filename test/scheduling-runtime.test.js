"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const Module=require("node:module");
const {createTenantResolver}=require("../src/voice/tenantResolver");
const {createSchedulingRegistry}=require("../src/voice/schedulingRegistry");
const {saveConfirmedRequest}=require("../src/voice/confirmedRequestStore");
const schema={cluster_id:"fixture",version:1,slot_definitions:{date:{type:"date"},time:{type:"time"},booking_reference:{type:"string"}},intents:[{intent:"reserve",required_slots:["date","time"],optional_slots:[],confirmation_slots:["date","time"]},{intent:"cancel",required_slots:["booking_reference"],optional_slots:[],confirmation_slots:["booking_reference"]}],intake_profile:{required:["date","time"],optional:["booking_reference"],slotQuestions:{date:"Date?",time:"Time?",booking_reference:"Reference?"}},scheduling:{timeZone:"UTC",intents:{reserve:"availability",cancel:"cancel_request"}}};
let next=0;
async function mint(tenant=1){
 return createTenantResolver({query:async sql=>sql.includes("tenant_phone_numbers")?{rows:[{tenant_id:tenant,is_active:true}]}:{rows:[{workflow_id:"fixture",workflow_version:1,is_active:true,definition_active:true,schema_json:schema}]}})({calledNumber:"+14165550101",callSid:"CA"+String(++next).padStart(32,"0")});
}
const slots={date:"2099-01-02",time:"10 AM"};
function entry(fn){return {tenantId:1,workflowId:"fixture",workflowVersion:1,lookupAvailability:fn};}
test("registry cannot be altered or selected by caller metadata",async()=>{
 let hits=0;const entries=[entry(async i=>{hits++;return {...i,status:"available",expiresAt:Date.now()+60000}})];
 const registry=createSchedulingRegistry(entries);entries[0].lookupAvailability=()=>{throw Error("replaced")};
 assert.equal(Object.isFrozen(registry),true);
 assert.equal((await registry.evaluate(await mint(1),"reserve",slots)).status,"available");
 assert.equal((await registry.evaluate(await mint(2),"reserve",{...slots,tenantId:1})).status,"unverified");
 assert.equal(hits,1);
 await assert.rejects(registry.evaluate({...await mint()},"reserve",slots),/INVALID_REQUEST_CONTEXT/);
 assert.throws(()=>createSchedulingRegistry([entry(()=>{}),entry(()=>{})]),/DUPLICATE/);
});
test("real session controller confirmation invokes trusted adapter and real persistence boundary",async t=>{
 let status="available",fail=false,calls=0,writes=[];
 const registry=createSchedulingRegistry([entry(async i=>{calls++;if(status==="throw")throw Error("fixture");return {...i,status,expiresAt:Date.now()+60000}})]);
 const query=async(sql,params)=>{assert.match(sql,/INSERT INTO public.aca_customer_requests/);assert.match(sql,/INSERT INTO public.aca_request_outbox/);writes.push(params);if(fail)throw Error("fixture DB");return {rows:[{id:1}]}};
 const original=Module._load;
 const target=require.resolve("../src/voice/sessionController");
 Module._load=function(request,parent,isMain){
  if(parent?.filename===target){
   if(request==="./workflowExtractor"||request==="./workflowReplyComposer")return {extractWorkflowTurn:()=>{throw Error("unexpected inference")},composeReply:()=>{throw Error("unexpected inference")}};
   if(request==="./schedulingStartup")return {getScheduling:()=>registry};
   if(request==="./confirmedRequestStore")return {saveConfirmedRequest:(...args)=>saveConfirmedRequest(...args,query)};
  }
  return original.apply(this,arguments);
 };
 t.after(()=>{Module._load=original;delete require.cache[target]});
 const controller=require(target),store=require("../src/voice/voiceSessionStore");
 async function setup(tenant=1,intent="reserve",values=slots){
  const context=await mint(tenant);assert.equal(context.ok,true);
  const s=store.createSession(context.callSid,{routingContext:context});s.active_intent=intent;s.slots={...values};s.workflowStatus="ready_for_confirmation";s.confirmationBlocked=false;
  t.after(()=>store.removeSession(context.callSid));
  return {s,context,yes:meta=>controller.handleCallerTurn({callSid:context.callSid,transcript:"yes",meta})};
 }
 let a=await setup();assert.equal((await a.yes()).replyType,"details_confirmed");assert.equal(calls,1);assert.equal(writes.length,1);assert.equal(writes[0][0],1);assert.deepEqual(JSON.parse(writes[0][5]),slots);
 assert.equal((await a.yes()).replyType,"acknowledgement");assert.equal(writes.length,1);
 status="unavailable";a=await setup();assert.equal((await a.yes()).replyType,"repair");assert.equal(writes.length,1);
 a=await setup(2);assert.match((await a.yes()).replyText,/not yet confirmed/);assert.equal(writes[1][0],2);assert.equal(calls,2);
 a=await setup(1,"cancel",{booking_reference:"synthetic"});assert.match((await a.yes()).replyText,/has not been changed/);assert.equal(writes[2][4],"cancel");assert.equal(calls,2);
 a=await setup();assert.equal((await a.yes({tenantId:2})).replyType,"routing_error");assert.equal(writes.length,3);
 status="available";fail=true;a=await setup();assert.equal((await a.yes()).replyType,"request_save_failed");assert.equal(a.s.workflowStatus,"ready_for_confirmation");
});
