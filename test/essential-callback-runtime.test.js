"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname,"../src/routes/twilio.js"),"utf8");
const start = source.indexOf("  onInterim: (text) => {",source.indexOf("ws.__sttStream = createStreamingTranscriber"));
const end = source.indexOf("  onError:",start);
assert.ok(start >= 0 && end > start);
const code = source.slice(start,end);
function make(fail = false) {
  const ws={},timers=[],logs=[]; let dispatches=0;
  const cb=new Function("ws","clearPendingVoiceTurn","setTimeout","dispatchPendingVoiceTurn","logs",`let inputVersion=0,pendingVersion=0;const streamActive=true,routingReady=true,guard={closed:false},activeCallSid="synthetic";const VOICE_LOG_PREFIX="test";const console={log(){},error(...args){logs.push(args)}};const isPlaybackLocked=()=>false,normalizeIncomingVoiceText=x=>x||"",getSession=()=>null,cancelSpeech=()=>{},getOpenExpectedSlot=()=>"phone",handleTranscriptPartial=()=>{},noteTranscriptStability=()=>{},handleSpeechInterrupted=()=>{};return ({${code}});`)(ws,()=>{},f=>{timers.push(f);return timers.length},()=>{dispatches++;if(fail)throw Error("synthetic callback 4165550100")},logs);
  return {ws,cb,timers,logs,count:()=>dispatches};
}
test("independent finals without speech start have distinct segments",()=>{
  const a=make();a.cb.onFinal("416");const first=a.ws.__callbackPendingSegment;a.cb.onFinal("555");assert.notEqual(first,a.ws.__callbackPendingSegment);
});
test("new interim survives previous final and shares revised final segment",()=>{
  const a=make();a.cb.onFinal("416");a.cb.onSpeechStart();a.cb.onInterim("555");a.cb.onSpeechEnd();assert.equal(a.ws.__callbackPendingSource,"interim");const segment=a.ws.__callbackPendingSegment;a.cb.onFinal("556");assert.equal(a.ws.__callbackPendingSegment,segment);
});
test("queued stale final cannot dispatch but current speech end can",async()=>{
  const a=make();a.cb.onFinal("416");a.cb.onSpeechStart();await a.timers[0]();assert.equal(a.count(),0);a.cb.onInterim("555");a.cb.onSpeechEnd();await a.timers[1]();assert.equal(a.count(),1);
});
test("queued stale speech end cannot dispatch after final",async()=>{
  const a=make();a.cb.onInterim("416");a.cb.onSpeechEnd();a.cb.onFinal("417");await a.timers[0]();assert.equal(a.count(),0);await a.timers[1]();assert.equal(a.count(),1);
});
test("synthetic streams do not share capture state",()=>{
  const a=make(),b=make();a.cb.onFinal("416");b.cb.onFinal("555");a.cb.onSpeechStart();assert.equal(b.ws.__pendingVoiceTranscript,"555");assert.equal(b.ws.__callbackPendingSegment,1);
});

test("dispatch exceptions do not disclose synthetic callback numbers",async()=>{
 const a=make(true);a.cb.onFinal("4165550100");await a.timers[0]();a.cb.onInterim("4165550100");a.cb.onSpeechEnd();await a.timers[1]();assert.equal(a.logs.length,2);assert.equal(JSON.stringify(a.logs).includes("4165550100"),false);assert.equal(a.logs[0][1].error,"dispatch_failed");assert.equal(a.logs[1][1].error,"dispatch_failed");
});
