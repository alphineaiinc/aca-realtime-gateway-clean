"use strict";
const test=require("node:test"), assert=require("node:assert/strict"), fs=require("node:fs"), vm=require("node:vm"), path=require("node:path");
function load(name,create){
 const filename=path.join(__dirname,"../src/voice",name+".js");
 const module={exports:{}};
 const sandbox={module,exports:module.exports,process:{env:{OPENAI_MODEL:"gpt-6-luna"},cwd:()=>"/synthetic"},console,require:id=>{
 if(id==="openai")return class{constructor(){this.chat={completions:{create}}}};
 if(id==="dotenv")return {config(){}};
 if(id==="path")return path;
 if(id==="./callerNumberPolicy")return {renderSpoken:String};
 throw Error("Unexpected dependency "+id);
 }};
 vm.runInNewContext(fs.readFileSync(filename,"utf8"),sandbox,{filename});
 return module.exports;
}
const fixture={clusterId:"synthetic",clusterSchema:{cluster_id:"synthetic"},session:{active_intent:"existing"},utterance:"synthetic",workflowState:{}};
const response=(content,finish_reason="stop",refusal=null)=>({choices:[{finish_reason,message:{content,refusal}}]});
test("actual extractor structured response and abort options",async()=>{
 const signal=new AbortController().signal;
 const m=load("workflowExtractor",async(req,opt)=>{assert.equal(req.model,"gpt-6-luna");assert.equal(req.response_format.type,"json_object");assert.equal(opt.signal,signal);assert.equal(opt.maxRetries,0);return response('{"intent":"synthetic"}');});
 assert.equal((await m.extractWorkflowTurn({...fixture,signal})).intent,"synthetic");
});
test("actual composer structured response",async()=>assert.equal(await load("workflowReplyComposer",async()=>response('{"reply_text":"Which date?"}')).composeReply(fixture),"Which date?"));
test("baseline extractor malformed response preserves intent",async()=>assert.equal((await load("workflowExtractor",async()=>response("invalid")).extractWorkflowTurn(fixture)).intent,"existing"));
test("corrected composer malformed response uses safe fallback",async()=>assert.equal(await load("workflowReplyComposer",async()=>response("invalid")).composeReply(fixture),"Sorry — could you repeat that?"));
test("corrected extractor rejects truncated response",async()=>assert.equal((await load("workflowExtractor",async()=>response('{"intent":"synthetic"}',"length")).extractWorkflowTurn(fixture)).intent,"existing"));
test("corrected composer rejects refusal content",async()=>assert.equal(await load("workflowReplyComposer",async()=>response('{"reply_text":"synthetic"}',"stop","refused")).composeReply(fixture),"Sorry — could you repeat that?"));
for(const [name,method] of [["workflowExtractor","extractWorkflowTurn"],["workflowReplyComposer","composeReply"]])test(name+" propagates synthetic abort",async()=>{const controller=new AbortController();controller.abort();await assert.rejects(load(name,async(req,opt)=>{assert.equal(opt.signal.aborted,true);throw Error("ABORT");})[method]({...fixture,signal:controller.signal}),/ABORT/);});

test("corrected extractor rejects refusal",async()=>assert.equal((await load("workflowExtractor",async()=>response('{"intent":"synthetic"}',"stop","refused")).extractWorkflowTurn(fixture)).intent,"existing"));
test("corrected composer rejects truncation",async()=>assert.equal(await load("workflowReplyComposer",async()=>response('{"reply_text":"synthetic"}',"length")).composeReply(fixture),"Sorry — could you repeat that?"));
test("corrected composer rejects nonstring reply",async()=>assert.equal(await load("workflowReplyComposer",async()=>response('{"reply_text":42}')).composeReply(fixture),"Sorry — could you repeat that?"));
