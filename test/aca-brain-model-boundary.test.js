"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../src/routes/brain.js"),"utf8");
const cases=[["valid",{choices:[{finish_reason:"stop",message:{content:" adapted "}}]},"adapted"],["truncated",{choices:[{finish_reason:"length",message:{content:"bad"}}]},"KB"],["refusal",{choices:[{finish_reason:"stop",message:{content:"bad",refusal:"no"}}]},"KB"],["missing",{},"KB"],["nonstring",{choices:[{finish_reason:"stop",message:{content:42}}]},"KB"],["blank",{choices:[{finish_reason:"stop",message:{content:" "}}]},"KB"]];
for(const [name,completion,expected] of cases)test(name,async()=>{
 let handler;const router={use(){},post(...args){handler=args.at(-1)}};
 const pool={query:async()=>({rows:[{answer:"KB",similarity:0.5}]})},noop=()=>{};
 const requireMock=id=>{switch(id){case "express":return {Router:()=>router,json:()=>noop};case "../security/ingressLimit":return {ingressLimit:()=>noop};case "../middleware/postgresRateLimit":return {createPostgresRateLimiter:()=>noop};case "../db/pool":return pool;case "openai":return class{constructor(){this.embeddings={create:async()=>({data:[{embedding:[1]}]})};this.chat={completions:{create:async()=>completion}}}};case "jsonwebtoken":return {verify:()=>({tenant_id:7})};case "../../tts":return {synthesizeSpeech:async()=>null};case "../brain/utils/tenantContext":return {getTenantRegion:async()=>null};default:throw Error(id)}};
 vm.runInNewContext(source,{require:requireMock,module:{exports:{}},process:{env:{}},console:{log:noop,warn:noop,error:noop}});
 let out;const res={status(){return this},json(x){out=x}};
 await handler({headers:{authorization:"Bearer synthetic"},body:{query:"test"}},res);
 assert.equal(out?.tuned_response,expected);
});
