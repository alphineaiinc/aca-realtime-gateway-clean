"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync(require("node:path").join(__dirname,"../tts.js"),"utf8");
function load(data,fail){
 const calls=[],logs=[],m={exports:{}},logger={log(...a){logs.push(a)},warn(...a){logs.push(a)},error(...a){logs.push(a)}};
 const invoke=async p=>{calls.push(p);if(fail)throw Object.assign(Error("synthetic secret"),{status:429});return data};
 const req=id=>{if(id.includes("voiceLogger"))return {operationalConsole:logger};if(id==="axios")return {post:async()=>({data:await invoke("elevenlabs")})};if(id==="openai")return class{constructor(){this.audio={speech:{create:async()=>({arrayBuffer:async()=>invoke("openai")})}}}};if(id==="path")return require("node:path");if(id.includes("elevenLabsRequest"))return {elevenLabsRequest:()=>({url:"synthetic",options:{}})};if(id.includes("voiceLocale"))return {isEvaluationOnlyVoiceLocale:()=>false};throw Error("optional")};
 vm.runInNewContext(source,{require:req,module:m,process:{env:{OPENAI_API_KEY:"synthetic",ELEVENLABS_API_KEY:"synthetic"}},Buffer,__dirname:".",__filename:"tts.js"});
 return {s:m.exports.synthesizeSpeech,calls,logs};
}
for(const provider of ["openai","elevenlabs"])test(provider+" empty audio rejected",async()=>{const x=load(Buffer.alloc(0));await assert.rejects(x.s("test","en-US",{provider}),{code:"TTS_PROVIDER_ERROR"});assert.deepEqual(x.calls,[provider]);});
for(const provider of ["openai","elevenlabs"])test(provider+" failure sanitized without fallback",async()=>{const x=load(Buffer.alloc(0),true);await assert.rejects(x.s("test","en-US",{provider}),{message:"Speech synthesis unavailable",code:"TTS_PROVIDER_ERROR",statusCode:429});assert.deepEqual(x.calls,[provider]);assert.ok(!JSON.stringify(x.logs).includes("synthetic secret"));});
test("default OpenAI PCM silence converts to mulaw",async()=>{const x=load(Buffer.alloc(6));assert.deepEqual(await x.s("test"),Buffer.from([255]));assert.deepEqual(x.calls,["openai"]);});
test("explicit ElevenLabs returns audio",async()=>{const x=load(Buffer.from([1,2,3]));assert.deepEqual(await x.s("test","en-US",{provider:"elevenlabs"}),Buffer.from([1,2,3]));assert.deepEqual(x.calls,["elevenlabs"]);});
for(const provider of ["openai","elevenlabs"])test(provider+" pre-abort prevents request",async()=>{const x=load(Buffer.alloc(6)),c=new AbortController();c.abort();await assert.rejects(x.s("test","en-US",{provider,signal:c.signal}),{code:"TTS_PROVIDER_ERROR"});assert.deepEqual(x.calls,[]);});
