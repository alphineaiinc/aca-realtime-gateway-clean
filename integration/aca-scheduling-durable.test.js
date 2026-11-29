"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),Module=require("node:module");
const {Pool}=require("pg");
const {createTenantResolver}=require("../src/voice/tenantResolver");
const {createSchedulingRegistry}=require("../src/voice/schedulingRegistry");
const {saveConfirmedRequest}=require("../src/voice/confirmedRequestStore");
test("actual PostgreSQL controller confirmation concurrency and reschedule request",async t=>{
 const pool=new Pool({connectionString:"postgres://schedule_fixture:schedule_fixture_only@127.0.0.1:5432/schedule_fixture",connectionTimeoutMillis:5000});
 t.after(()=>pool.end());
 await pool.query("CREATE TABLE public.master_tenants(id INTEGER PRIMARY KEY); INSERT INTO public.master_tenants VALUES(1),(2); CREATE TABLE public.voice_workflow_definitions(workflow_id TEXT,version INTEGER,PRIMARY KEY(workflow_id,version)); INSERT INTO public.voice_workflow_definitions VALUES('fixture',1)");
 await pool.query(fs.readFileSync("migrations/009_customer_requests.sql","utf8"));
 const schema={cluster_id:"fixture",version:1,slot_definitions:{date:{type:"date"},time:{type:"time"},booking_reference:{type:"string"}},intents:[{intent:"reserve",required_slots:["date","time"],optional_slots:[],confirmation_slots:["date","time"]},{intent:"change",required_slots:["booking_reference","date","time"],optional_slots:[],confirmation_slots:["booking_reference","date","time"]}],intake_profile:{required:["date","time"],optional:["booking_reference"],slotQuestions:{date:"Date?",time:"Time?",booking_reference:"Reference?"}},scheduling:{timeZone:"UTC",intents:{reserve:"availability",change:"reschedule_request"}}};
 let calls=0,enter,release;const entered=new Promise(r=>enter=r),gate=new Promise(r=>release=r);
 const registry=createSchedulingRegistry([{tenantId:1,workflowId:"fixture",workflowVersion:1,lookupAvailability:async i=>{calls++;enter();await gate;return {...i,status:"available",expiresAt:Date.now()+60000}}}]);
 const original=Module._load,target=require.resolve("../src/voice/sessionController");
 Module._load=function(request,parent){if(parent?.filename===target){if(request==="./workflowExtractor"||request==="./workflowReplyComposer")return {};if(request==="./schedulingStartup")return {getScheduling:()=>registry};if(request==="./confirmedRequestStore")return {saveConfirmedRequest:(...a)=>saveConfirmedRequest(...a,pool.query.bind(pool))};}return original.apply(this,arguments)};
 t.after(()=>{Module._load=original;delete require.cache[target]});
 const controller=require(target),store=require("../src/voice/voiceSessionStore");
 let n=0;
 async function setup(intent="reserve",tenant=1){
 const callSid="CA"+String(++n).padStart(32,"0");
 const ctx=await createTenantResolver({query:async sql=>sql.includes("tenant_phone_numbers")?{rows:[{tenant_id:tenant,is_active:true}]}:{rows:[{workflow_id:"fixture",workflow_version:1,is_active:true,definition_active:true,schema_json:schema}]}})({calledNumber:"+14165550101",callSid});
 assert.equal(ctx.ok,true);const s=store.createSession(callSid,{routingContext:ctx});s.active_intent=intent;s.slots={date:"2099-01-02",time:"10 AM",...(intent==="change"?{booking_reference:"synthetic"}:{})};s.workflowStatus="ready_for_confirmation";s.confirmationBlocked=false;
 t.after(()=>store.removeSession(callSid));return {s,ctx,yes:()=>controller.handleCallerTurn({callSid,transcript:"yes"})};
 }
 const a=await setup(),first=a.yes();
 try{await Promise.race([entered,first.then(()=>{throw Error("adapter not reached")})]);assert.equal((await a.yes()).replyType,"turn_in_progress");a.s.slots.time="11 AM";}finally{release()}
 assert.equal((await first).replyType,"details_confirmed");assert.equal(calls,1);
 const b=await setup("change");assert.match((await b.yes()).replyText,/has not been changed/);
 const rows=(await pool.query("SELECT tenant_id,intent,details FROM public.aca_customer_requests ORDER BY id")).rows;
 assert.equal(rows.length,2);assert.equal(rows[0].details.time,"10 AM");assert.equal(rows[1].intent,"change");assert.equal(rows[1].details.booking_reference,"synthetic");
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.aca_request_outbox")).rows[0].n,2);
 await assert.rejects(pool.query("INSERT INTO public.aca_request_outbox(request_id,tenant_id) SELECT id,2 FROM public.aca_customer_requests LIMIT 1"),e=>e.code==="23505"||e.code==="23503");
});
