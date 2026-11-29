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
test("explicit startup composition reaches actual controller and cannot be replaced",async t=>{
 const startup=require("../src/voice/schedulingStartup");
 assert.throws(()=>startup.getScheduling(),/NOT_INITIALIZED/);
 let calls=0,writes=0;
 const registry=startup.initializeScheduling([entry(async i=>{calls++;return {...i,status:"unavailable",expiresAt:Date.now()+60000}})]);
 assert.equal(startup.getScheduling(),registry);
 assert.throws(()=>startup.initializeScheduling([]),/ALREADY_INITIALIZED/);
 const original=Module._load,target=require.resolve("../src/voice/sessionController");
 Module._load=function(request,parent){
  if(parent?.filename===target){
   if(request==="./workflowExtractor"||request==="./workflowReplyComposer")return {};
   if(request==="./confirmedRequestStore")return {saveConfirmedRequest:(...args)=>saveConfirmedRequest(...args,async()=>{writes++;return {rows:[{id:1}]}})};
  }
  return original.apply(this,arguments);
 };
 t.after(()=>{Module._load=original;delete require.cache[target]});
 const controller=require(target),store=require("../src/voice/voiceSessionStore");
 for(const tenant of [1,2]){
  const c=await mint(tenant);assert.equal(c.ok,true);
  const s=store.createSession(c.callSid,{routingContext:c});s.active_intent="reserve";s.slots={...slots};s.workflowStatus="ready_for_confirmation";s.confirmationBlocked=false;
  t.after(()=>store.removeSession(c.callSid));
  const result=await controller.handleCallerTurn({callSid:c.callSid,transcript:"yes"});
  assert.equal(result.replyType,tenant===1?"repair":"details_confirmed");
 }
 assert.equal(calls,1);assert.equal(writes,1);
});
test("actual entrypoint initializes empty registry before mounting voice routes",()=>{
 const source=require("node:fs").readFileSync(require.resolve("../index.js"),"utf8");
 const init='require("./src/voice/schedulingStartup").initializeScheduling([]);';
 assert.equal(source.split(init).length,2);
 assert.ok(source.indexOf(init)<source.indexOf('} = require("./src/routes/twilio");'));
 const {execFileSync}=require("node:child_process");
 execFileSync(process.execPath,["-e",'const s=require("./src/voice/schedulingStartup"); const r=s.initializeScheduling([]); if(!Object.isFrozen(r)||s.getScheduling()!==r)process.exit(1)'],{cwd:require("node:path").resolve(__dirname,".."),stdio:"pipe"});
});
