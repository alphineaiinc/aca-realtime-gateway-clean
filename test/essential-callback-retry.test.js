"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const s=fs.readFileSync(path.join(__dirname,"../src/routes/twilio.js"),"utf8");
const i=s.indexOf("if (dispatchedPendingVersion !== pendingVersion &&");
assert.ok(i>=0);
const code=s.slice(i,s.indexOf("\n    }",i)+6);
for(const [name,old,current,active,closed,expected] of [["new pending",1,2,true,false,1],["same pending",1,1,true,false,0],["closed",1,2,true,true,0]])test("dispatch finalizer: "+name,()=>{let count=0;const ws={__pendingVoiceTranscript:"4165550100"};new Function("dispatchedPendingVersion","pendingVersion","ws","streamActive","guard","clearPendingVoiceTurn","setTimeout","dispatchPendingVoiceTurn",code)(old,current,ws,active,{closed},()=>{},f=>{f();return 1},async()=>{count++});assert.equal(count,expected)});
