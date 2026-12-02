"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {createOfflineLanguageEvaluation} = require("../src/voice/offlineLanguageEvaluation");
const {resolveSchedule} = require("../src/voice/scheduleTimePolicy");
const {temporalSlotValid} = require("../src/voice/temporalSlotPolicy");
const required = ["date","time","place"], optional = ["arrival"];
const schema = timeZone => ({cluster_id:"fixture",version:1,scheduling:{timeZone},slot_definitions:{date:{type:"date"},time:{type:"time"},place:{type:"string"},arrival:{type:"date"}},intents:[{intent:"appointment",required_slots:required,optional_slots:optional,confirmation_slots:[...required,...optional],scheduling:{operation:"book"}}],intake_profile:{required,optional,slotQuestions:Object.fromEntries([...required,...optional].map(k=>[k,"Provide "+k]))}});
const slots = {date:"2026-12-03",time:"10:00",place:"Ikeja"};
const extract = slot_updates => ({intent:"appointment",intent_confidence:0.95,slot_updates});
const correct = slot_corrections => ({intent:"appointment",intent_confidence:0.95,slot_corrections});
function fixture(locale="pcm-NG",timeZone="Africa/Lagos") {
  const evaluate=createOfflineLanguageEvaluation({tenantId:7,sessionId:"fixture",locale,schema:schema(timeZone)});
  const turn=(transcript,extraction)=>evaluate({tenantId:7,sessionId:"fixture",transcript,extraction});
  const begin=()=>assert.equal(turn("I wan book",extract(slots)).status,"review_details");
  return {turn,begin};
}
function collecting(f,r,missing){assert.equal(r.status,"collect_details");assert.equal(r.missing,missing);assert.equal(f.turn("Yes").status,"clarify");}
test("relative, yearless and unrecognized extracted dates cannot reach confirmation",()=>{
  for(const date of ["tomorrow","next market day","3 December","2026-13-01","2026-12-03 or 04"]){const f=fixture();collecting(f,f.turn("Book that day",extract({...slots,date})),"date");}
});
test("bare hour and unresolved local time are not exact clock values",()=>{
  for(const time of ["3","after market","10-ish","10:00 or 11:00"]){const f=fixture("en-NG");collecting(f,f.turn("Book that time",extract({...slots,time})),"time");}
});
test("lossy daypart substring normalization cannot turn ambiguous corrections into review",()=>{
  for(const time of ["maybe 3 in the afternoon or 4","13 in the afternoon","0 in the afternoon"]){const f=fixture();f.begin();collecting(f,f.turn("Change am",correct({time})),"time");}
});
test("invalid ordinary date update cannot retain the stale date during collection",()=>{
  const f=fixture();assert.equal(f.turn("Book 3 December",extract({date:"2026-12-03",time:"10:00"})).status,"collect_details");
  collecting(f,f.turn("Tomorrow at Ikeja",extract({date:"tomorrow",place:"Ikeja"})),"date");
});
test("explicit schedule timezone rejects a nonexistent or duplicated local clock",()=>{
  for(const [date,time] of [["2026-03-08","02:30"],["2026-11-01","01:30"]]){assert.equal(resolveSchedule({date,time,timeZone:"America/Toronto"}),null);const f=fixture("en-NG","America/Toronto");collecting(f,f.turn("Book that time",extract({...slots,date,time})),"time");}
});
test("invalid supplied optional confirmation date cannot reach review",()=>{
  const f=fixture();f.begin();collecting(f,f.turn("Change arrival",correct({arrival:"next week"})),"arrival");
});
test("explicit valid Lagos schedule and exact daypart correction still receive fresh review",()=>{
  assert.equal(temporalSlotValid("date",slots.date),true);assert.equal(resolveSchedule({...slots,timeZone:"Africa/Lagos"}).instant,"2026-12-03T09:00:00.000Z");
  const f=fixture();f.begin();const r=f.turn("Make e be three in the afternoon",correct({time:"3 in the afternoon"}));assert.equal(r.status,"review_details");assert.equal(r.slots.time,"15:00");assert.equal(f.turn("Yes").status,"confirmed_fixture");
});
test("valid explicit correction recovers from invalid temporal collection without stale affirmation",()=>{
  const f=fixture();f.begin();collecting(f,f.turn("Change date",correct({date:"2026-02-30"})),"date");const r=f.turn("Use 4 December",correct({date:"2026-12-04"}));assert.equal(r.status,"review_details");assert.equal(r.slots.date,"2026-12-04");assert.equal(f.turn("Yes").status,"confirmed_fixture");
});
test("ambiguous twelve at night cannot normalize to noon",()=>{
  const f=fixture();f.begin();collecting(f,f.turn("Make e twelve in the night",correct({time:"12 in the night"})),"time");const r=f.turn("Use twelve AM",correct({time:"12 AM"}));assert.equal(r.status,"review_details");assert.equal(f.turn("Yes").status,"confirmed_fixture");
});
