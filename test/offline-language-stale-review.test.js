"use strict";
const test=require("node:test");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {compileFunction}=require("node:vm");
// Dependency fixtures isolate the actual evaluator confirmation control flow.
const dependencies = {
  "./voiceLocale":{classifyVoiceLocale:tag=>({tag,offlineText:true,evaluationOnly:true,recognition:false,synthesis:false})},
  "./clusterSchemaLoader":{validateWorkflowSchema:x=>x},
  "./workflowStateEngine":{computeWorkflowState:({session,extraction})=>({intent:extraction.intent||session.active_intent,slots:{...session.slots,...(extraction.slot_updates||extraction.slots),...extraction.slot_corrections},nextMissingSlot:null,confirmationPending:true})}
};
function runCases(create, check) {
  function fixture() {
    const evaluate = create({tenantId:7,sessionId:"fixture",locale:"pcm-NG",schema:{intents:[{intent:"appointment",required_slots:["place"],optional_slots:[],confirmation_slots:["place"]}]}});
    const turn = (transcript, extraction) => evaluate({tenantId:7,sessionId:"fixture",transcript,extraction});
    const begin = () => { if(turn("Book Ikeja",{intent:"appointment",intent_confidence:0.95,slot_updates:{place:"Ikeja"}}).status!=="review_details")throw Error("fixture setup"); };
    return {turn,begin};
  }
  for (const field of ["slot_updates","slots"]) {
    check("nonaffirmative "+field+" invalidates old review",()=>{
      const f=fixture(); f.begin();
      const changed=f.turn("Actually Lekki",{intent:"appointment",intent_confidence:0.95,[field]:{place:"Lekki"}});
      const subsequent=f.turn("Yes");
      if(changed.status!=="clarify" || subsequent.status!=="clarify")throw Error("stale review: "+changed.status+" / "+subsequent.status);
    });
  }
  check("ambiguous response without changes retains review",()=>{
    const f=fixture();f.begin();
    if(f.turn("Could you repeat?").status!=="clarify_confirmation" || f.turn("Yes").status!=="confirmed_fixture")throw Error("unchanged review lost");
  });
  check("explicit correction still requires fresh review",()=>{
    const f=fixture();f.begin();
    const r=f.turn("Actually Lekki",{intent:"appointment",intent_confidence:0.95,slot_corrections:{place:"Lekki"}});
    if(r.status!=="review_details" || r.slots.place!=="Lekki" || f.turn("Yes").status!=="confirmed_fixture")throw Error("correction path broken");
  });
}
const mod={exports:{}};
compileFunction(readFileSync(join(__dirname,"../src/voice/offlineLanguageEvaluation.js"),"utf8"),["require","module"])(name=>{if(!Object.hasOwn(dependencies,name))throw Error(name);return dependencies[name]},mod);
runCases(mod.exports.createOfflineLanguageEvaluation,test);
