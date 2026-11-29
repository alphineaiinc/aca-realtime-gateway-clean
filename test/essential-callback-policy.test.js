"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const policy = require("../src/voice/callerNumberPolicy");
test("international digits remain intact", () => {
  assert.equal(policy.toStoredForm("+234 201 555 0100"), "+2342015550100");
  assert.equal(policy.assess("+234 201 555 0100").validated, true);
});
test("numeric and separator log values are redacted", () => {
  assert.equal(policy.redactForLog(4165550100), "[redacted numeric value]");
  assert.equal(policy.redactDigitRuns("416/555_0100"), "[10 digits]");
});
test("overflow cannot become a stored number", () => {
  assert.equal(policy.toStoredForm("+1234567890123456"), null);
});
test("duplicate sequence does not append digits", () => {
  const state = policy.accumulate(null, {text:"416",seq:1});
  assert.deepEqual(policy.accumulate(state,{text:"416",seq:1}),state);
});

test("revised interim replaces only its own segment", () => {
  const interim = policy.accumulate(null,{text:"416",source:"interim",seq:1,segment:1});
  assert.equal(policy.captureValue(policy.accumulate(interim,{text:"4175550100",source:"final",seq:2,segment:1})), "4175550100");
  assert.equal(policy.captureValue(policy.accumulate(interim,{text:"5550100",source:"final",seq:2,segment:2})), "4165550100");
});
test("independent repeated final chunks remain intact", () => {
  const first = policy.accumulate(null,{text:"555",source:"final",seq:1,segment:1});
  assert.equal(policy.captureValue(policy.accumulate(first,{text:"555",source:"final",seq:2,segment:2})), "555555");
});

test("spoken English callback digits are redacted without removing ordinary single number words",()=>{
 assert.equal(policy.redactDigitRuns("four one six five five five zero one zero zero"),"[redacted spoken digits]");
 assert.equal(policy.redactDigitRuns("ONE two, three-four"),"[redacted spoken digits]");
 assert.equal(policy.redactDigitRuns("one appointment"),"one appointment");
});
