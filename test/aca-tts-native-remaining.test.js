"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync(require("node:path").join(__dirname,"../tts.js"),"utf8");
function load(data,controller){
 const calls=[],m={exports:{}},logger={log(){},warn(){},error(){}};
 const invoke=async(p,opts)=>{calls.push(p);if(controller){assert.equal(opts.signal,controller.signal);if(p==="openai")assert.equal(opts.maxRetries,0);controller.abort();}return data};
 const req=id=>{if(id.includes("voiceLogger"))return {operationalConsole:logger};if(id==="axios")return {post:async(u,b,o)=>({data:await invoke("elevenlabs",o)})};if(id==="openai")return class{constructor(){this.audio={speech:{create:async(b,o)=>({arrayBuffer:async()=>invoke("openai",o)})}}}};if(id==="path")return require("node:path");if(id.includes("elevenLabsRequest"))return {elevenLabsRequest:()=>({url:"synthetic",options:{}})};if(id.includes("voiceLocale"))return {isEvaluationOnlyVoiceLocale:()=>false};throw Error("optional")};
 vm.runInNewContext(source,{require:req,module:m,process:{env:{OPENAI_API_KEY:"synthetic",ELEVENLABS_API_KEY:"synthetic"}},Buffer,__dirname:".",__filename:"tts.js"});
 return {s:m.exports.synthesizeSpeech,calls};
}
test("full module native PCM silence",async()=>{const x=load(Buffer.alloc(48000));assert.deepEqual(await x.s("test"),Buffer.alloc(8000,255));assert.deepEqual(x.calls,["openai"]);});
test("full module native PCM signed samples",async()=>{const b=Buffer.alloc(18);b.writeInt16LE(1000,6);b.writeInt16LE(-1000,12);const x=load(b);assert.deepEqual(await x.s("test"),Buffer.from([255,206,78]));assert.deepEqual(x.calls,["openai"]);});
for(const provider of ["openai","elevenlabs"])test(provider+" in-flight abort discards late audio",async()=>{const c=new AbortController(),x=load(Buffer.alloc(6),c);await assert.rejects(x.s("test","en-US",{provider,signal:c.signal}),{code:"TTS_PROVIDER_ERROR",provider});assert.equal(c.signal.aborted,true);assert.deepEqual(x.calls,[provider]);});
