"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {resolveSchedule}=require("../src/voice/scheduleTimePolicy");
const {createSchedulingBoundary}=require("../src/voice/schedulingBoundary");
const {createTenantResolver}=require("../src/voice/tenantResolver");
const {validateWorkflowSchema}=require("../src/voice/clusterSchemaLoader");
const now=Date.parse("2026-01-01T00:30:00Z");
const clock=()=>now;
const slots={date:"2026-01-02",time:"10 AM"};
function schema(){
 const defs={date:{type:"date"},time:{type:"time"},booking_reference:{type:"string"}};
 const intent=(intent,required_slots)=>({intent,required_slots,optional_slots:[],confirmation_slots:required_slots});
 return {cluster_id:"fixture",version:1,slot_definitions:defs,intents:[intent("reserve",["date","time"]),intent("cancel",["booking_reference"]),intent("change",["booking_reference","date","time"])],intake_profile:{required:["date","time"],optional:["booking_reference"],slotQuestions:{date:"Date?",time:"Time?",booking_reference:"Reference?"}},scheduling:{timeZone:"America/Toronto",intents:{reserve:"availability",cancel:"cancel_request",change:"reschedule_request"}}};
}
async function context(tenantId=1,s=schema()){
 return createTenantResolver({query:async(sql)=>sql.includes("tenant_phone_numbers")?{rows:[{tenant_id:tenantId,is_active:true}]}:{rows:[{workflow_id:"fixture",workflow_version:1,is_active:true,definition_active:true,schema_json:s}]}})({calledNumber:"+14165550101",callSid:"CA"+"1".repeat(32)});
}
test("relative dates use tenant-local calendar, not UTC",()=>{
 assert.equal(resolveSchedule({date:"tomorrow",time:"10 AM",timeZone:"America/Toronto",now}).instant,"2026-01-01T15:00:00.000Z");
 assert.equal(resolveSchedule({date:"tomorrow",time:"10 AM",timeZone:"Africa/Lagos",now}).instant,"2026-01-02T09:00:00.000Z");
});
test("DST gap and overlap rejected; normal neighboring time accepted",()=>{
 const f=(date,time)=>resolveSchedule({date,time,timeZone:"America/Toronto",now});
 assert.equal(f("2026-03-08","02:30"),null);assert.equal(f("2026-11-01","01:30"),null);
 assert.equal(f("2026-03-08","03:30").instant,"2026-03-08T07:30:00.000Z");
});
test("invalid, past and ambiguous bare hour rejected",()=>{
 for(const [date,time,timeZone] of [["2026-02-30","10 AM","UTC"],["2026-01-02","25:00","UTC"],["2026-01-02","10","UTC"],["2025-12-31","10 AM","UTC"],["2026-01-02","10 AM","Invalid/Zone"]])assert.equal(resolveSchedule({date,time,timeZone,now}),null);
});
test("schema rejects unknown action and missing required booking reference",()=>{
 const a=schema();a.scheduling.intents.reserve="mutate";assert.throws(()=>validateWorkflowSchema(a));
 const b=schema();b.intents[1].required_slots=["date"];assert.throws(()=>validateWorkflowSchema(b));
});
test("trusted availability evidence must bind tenant, instant, intent, revision and expiry",async()=>{
 const c=await context();assert.equal(c.ok,true);
 const response=input=>({...input,status:"available",expiresAt:now+1000});
 const evaluate=lookupAvailability=>createSchedulingBoundary({lookupAvailability,now:clock})(c,"reserve",slots);
 assert.deepEqual(await evaluate(async i=>{assert.equal(i.tenantId,1);assert.equal(i.instant,"2026-01-02T15:00:00.000Z");return response(i)}),{status:"available"});
 for(const patch of [{tenantId:2},{instant:"2026-01-03T15:00:00.000Z"},{intent:"change"},{workflowVersion:2},{expiresAt:now},{status:"confirmed"}])assert.deepEqual(await evaluate(async i=>({...response(i),...patch})),{status:"unverified"});
 assert.deepEqual(await evaluate(async i=>({...response(i),status:"unavailable"})),{status:"unavailable"});
 assert.deepEqual(await evaluate(async()=>{throw Error("fixture")}),{status:"unverified"});
 assert.deepEqual(await evaluate(undefined),{status:"unverified"});
});
test("forged routing denied; unconfigured intent remains request only",async()=>{
 const c=await context(),run=createSchedulingBoundary({now:clock});
 await assert.rejects(run({...c},"reserve",slots),/INVALID_REQUEST_CONTEXT/);
 assert.deepEqual(await run(c,"unknown",slots),{status:"request_only"});
 assert.deepEqual(await run(c,"reserve",{date:"tomorrow",time:"3"}),{status:"clarify_schedule"});
});
test("change requests do not invoke availability or mutate booking",async()=>{
 const c=await context();let called=0;const run=createSchedulingBoundary({now:clock,lookupAvailability:async()=>{called++;throw Error("unexpected")}});
 assert.deepEqual(await run(c,"cancel",{}),{status:"clarify_reference"});
 assert.deepEqual(await run(c,"cancel",{booking_reference:"fixture"}),{status:"staff_review",action:"cancel_request"});
 assert.deepEqual(await run(c,"change",{...slots,booking_reference:"fixture"}),{status:"staff_review",action:"reschedule_request"});
 assert.deepEqual(await run(c,"change",{date:"2025-01-01",time:"10 AM",booking_reference:"fixture"}),{status:"clarify_schedule"});
 assert.equal(called,0);
});
