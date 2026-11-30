"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {temporalSlotValid}=require("../src/voice/temporalSlotPolicy");
const {computeWorkflowState}=require("../src/voice/workflowStateEngine");
const {canConfirmNow}=require("../src/voice/slotEnforcement");
test("impossible explicit dates, times and invalid timezone rejected",()=>{
 for(const [k,v] of [["date","03/04/2027"],["date","2026-02-29"],["date","31 April"],["date","2026-13-01"],["time","25:00"],["time","9:60"],["time","13 PM"],["time","PM"],["timezone","Not/AZone"]])assert.equal(temporalSlotValid(k,v),false,k+" "+v);
});
test("valid explicit and natural-language values retained without timezone inference",()=>{
 for(const [k,v] of [["date","2028-02-29"],["date","tomorrow"],["date","29 February"],["time","7 PM"],["time","23:59"],["time","after lunch"],["timezone","Africa/Lagos"]])assert.equal(temporalSlotValid(k,v),true,k+" "+v);
});
test("workflow and session required-slot guards reject impossible stored or extracted values",()=>{
 const schema={slot_definitions:{date:{type:"date"},time:{type:"time"}},intents:[{intent:"reservation",required_slots:["date","time"]}]};
 const profile={required:["date","time"]};
 for(const slots of [{date:"2026-02-29",time:"7 PM"},{date:"tomorrow",time:"25:00"}]){
  const state=computeWorkflowState({clusterSchema:schema,session:{active_intent:"reservation",slots},extraction:{}});
  assert.equal(state.workflowStatus,"collecting");assert.equal(canConfirmNow(profile,slots),false);
 }
 const good={date:"tomorrow",time:"7 PM"};
 assert.equal(computeWorkflowState({clusterSchema:schema,session:{active_intent:"reservation",slots:good},extraction:{}}).workflowStatus,"ready_for_confirmation");
 assert.equal(canConfirmNow(profile,good),true);
});
