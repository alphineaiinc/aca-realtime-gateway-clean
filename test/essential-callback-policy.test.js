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
