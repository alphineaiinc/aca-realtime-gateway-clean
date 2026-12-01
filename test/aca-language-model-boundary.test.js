"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync(require("node:path").join(__dirname,"../index.js"),"utf8");
const functions=source.slice(source.indexOf("async function detectTamilSmart"),source.indexOf("// --- Handle incoming STT response ---"));
for(const [name,finish_reason,content,refusal,valid] of [["valid","stop","ta-IN",null,true],["truncated","length","ta-IN",null,false],["refusal","stop","ta-IN","no",false],["invalid","stop","not a locale",null,false]])test(name,async()=>{
 const f=vm.runInNewContext(functions+";({detectTamilSmart,detectLanguageWithOpenAI})",{openai:{chat:{completions:{create:async()=>({choices:[{finish_reason,message:{content,refusal}}]})}}},console:{log(){},warn(){}}});
 assert.equal(await f.detectTamilSmart("hello"),valid);
 if(valid)assert.equal(await f.detectLanguageWithOpenAI("hello"),"ta-IN");
 else await assert.rejects(f.detectLanguageWithOpenAI("hello"),/INVALID_LANGUAGE_RESPONSE/);
});
