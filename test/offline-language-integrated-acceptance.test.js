"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {createOfflineLanguageEvaluation} = require("../src/voice/offlineLanguageEvaluation");
const {classifyVoiceLocale,requireVoiceCapability} = require("../src/voice/voiceLocale");
const slot_definitions = {date:{type:"date"},time:{type:"time"},phone:{type:"phone"},party_size:{type:"integer"},place:{type:"string"},arrival:{type:"date"}};
const required = Object.keys(slot_definitions);
const schema = {cluster_id:"fixture",version:1,scheduling:{timeZone:"Africa/Lagos"},slot_definitions,intents:[{intent:"appointment",required_slots:required,optional_slots:[],confirmation_slots:required,scheduling:{operation:"book"}}],intake_profile:{required,optional:[],slotQuestions:Object.fromEntries(required.map(k=>[k,"Provide "+k]))}};
const slots = {date:"2026-12-03",time:"10:00",phone:"+2348000000001",party_size:2,place:"Ikeja",arrival:"2026-12-03"};
const extract = (slot_updates,more={})=>({intent:"appointment",intent_confidence:0.95,slot_updates,...more});
const correction = slot_corrections=>({intent:"appointment",intent_confidence:0.95,slot_corrections});
function fixture(locale="pcm-NG",tenantId=7,sessionId="fixture"){
 const evaluate=createOfflineLanguageEvaluation({tenantId,sessionId,locale,schema});
 const turn=(transcript,extraction,extra={})=>evaluate({tenantId,sessionId,transcript,extraction,...extra});
 const begin=()=>assert.equal(turn("I wan book for Ikeja",extract(slots)).status,"review_details");
 return {turn,begin};
}
test("real dependencies normalize mixed-language time correction and preserve Nigerian callback",()=>{
 const f=fixture("PCM-ng");f.begin();const r=f.turn("Make e be three in the afternoon",correction({time:"3 in the afternoon"}));
 assert.equal(r.status,"review_details");assert.equal(r.slots.time,"15:00");assert.equal(r.slots.phone,slots.phone);assert.equal(f.turn("Yes").status,"confirmed_fixture");assert.equal(f.turn("Yes").status,"clarify");
});
test("real phone policy and explicit impossible dates deny corrected review",()=>{
 for(const [key,value] of [["phone","+23408000000001"],["date","2026-02-30"],["time","25:00"]]){
  const f=fixture("en-NG");f.begin();const r=f.turn("Please correct this",correction({[key]:value}));assert.equal(r.status,"collect_details");assert.equal(r.missing,key);assert.equal(f.turn("Yes").status,"clarify");
 }
});
test("schema-typed date with non-temporal name must reject impossible explicit value",()=>{
 const f=fixture();f.begin();const r=f.turn("Change arrival",correction({arrival:"2026-02-30"}));assert.equal(r.status,"collect_details");assert.equal(r.missing,"arrival");assert.equal(f.turn("Yes").status,"clarify");
});
test("noninteger or nonnumeric corrected party size cannot become confirmed",()=>{
 for(const value of ["two-ish",2.5]){const f=fixture();f.begin();const r=f.turn("Change number of people",correction({party_size:value}));assert.equal(r.status,"collect_details");assert.equal(r.missing,"party_size");assert.equal(f.turn("Yes").status,"clarify");}
});
test("uncertain explicit correction invalidates stale confirmation",()=>{
 const f=fixture();f.begin();assert.equal(f.turn("Maybe eleven",correction({time:"11:00"}),{uncertain:true}).status,"clarify");assert.equal(f.turn("Yes").status,"clarify");
});
test("uncertain affirmation without correction retains reviewed fixture for later clear response",()=>{
 const f=fixture();f.begin();assert.equal(f.turn("Yes",null,{uncertain:true}).status,"clarify");assert.equal(f.turn("Yes").status,"confirmed_fixture");
});
test("typed date correction with ambiguous numeric order remains collecting",()=>{
 const f=fixture();f.begin();const r=f.turn("Change arrival",correction({arrival:"03/12/2026"}));assert.equal(r.status,"collect_details");assert.equal(r.missing,"arrival");
});
test("real registry excludes provider admission and cross-session mutation",()=>{
 for(const locale of ["pcm-NG","en-NG"]){assert.equal(classifyVoiceLocale(locale).offlineText,true);for(const cap of ["recognition","synthesis"])assert.throws(()=>requireVoiceCapability(locale,cap),/UNVERIFIED/);}
 const f=fixture();f.begin();assert.equal(f.turn("Yes",correction({time:"11:00"}),{tenantId:8}).status,"denied");assert.equal(f.turn("Yes",correction({time:"11:00"}),{requestedLocale:"en-NG"}).status,"clarify_language");assert.equal(f.turn("Yes",{handoff_required:true}).status,"staff_review");assert.equal(f.turn("Yes").status,"clarify");
});
