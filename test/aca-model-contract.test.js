"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
// Proposed offline contract only; no SDK, credentials or network.
async function qualify(create, messages, signal) {
  const response = await create({model:"gpt-6-luna", reasoning_effort:"none", response_format:{type:"json_object"}, messages}, {signal,maxRetries:0});
  const choice = response?.choices?.[0];
  if (choice?.finish_reason !== "stop" || choice.message?.refusal || typeof choice.message?.content !== "string") throw Error("INVALID_RESPONSE");
  const value = JSON.parse(choice.message.content);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("INVALID_OBJECT");
  return value;
}
const response = content => ({choices:[{finish_reason:"stop",message:{content}}]});
test("structured extraction fixture and request boundary",async()=>{
  const signal = new AbortController().signal;
  const result = await qualify(async (request,options)=>{
    assert.equal(request.model,"gpt-6-luna"); assert.equal(request.reasoning_effort,"none");
    assert.deepEqual(request.response_format,{type:"json_object"}); assert.equal(options.signal,signal); assert.equal(options.maxRetries,0);
    return response('{"intent":"synthetic","slot_updates":{}}');
  },[],signal);
  assert.deepEqual(result,{intent:"synthetic",slot_updates:{}});
});
test("structured reply fixture",async()=>assert.deepEqual(await qualify(async()=>response('{"reply_text":"Which date?"}'),[]),{reply_text:"Which date?"}));
test("malformed JSON rejected",async()=>assert.rejects(qualify(async()=>response("not JSON"),[])));
test("non-object JSON rejected",async()=>assert.rejects(qualify(async()=>response("[]"),[])));
test("missing choice rejected",async()=>assert.rejects(qualify(async()=>({choices:[]}),[])));
test("truncation rejected",async()=>assert.rejects(qualify(async()=>({choices:[{finish_reason:"length",message:{content:"{}"}}]}),[])));
test("refusal rejected",async()=>assert.rejects(qualify(async()=>({choices:[{finish_reason:"stop",message:{content:"{}",refusal:"synthetic"}}]}),[])));
test("transport timeout propagated without retry",async()=>{let calls=0; await assert.rejects(qualify(async()=>{calls++;throw Error("TIMEOUT");},[]),/TIMEOUT/);assert.equal(calls,1);});
