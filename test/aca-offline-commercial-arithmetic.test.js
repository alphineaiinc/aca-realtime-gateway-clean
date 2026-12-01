"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
// Planning-only USD 25 cents/minute; half-up is not adopted billing policy.
function cents(seconds) {
  if (typeof seconds !== "bigint" || seconds < 0n) throw Error("INVALID_DURATION");
  return (seconds * 25n + 30n) / 60n;
}
test("exact minute",()=>assert.equal(cents(60n),25n));
test("zero",()=>assert.equal(cents(0n),0n));
test("half cent",()=>assert.equal(cents(6n),3n));
test("large integer",()=>assert.equal(cents(60000000000000000000n),25000000000000000000n));
test("negative",()=>assert.throws(()=>cents(-1n)));
test("fractional",()=>assert.throws(()=>cents(1.5)));
test("aggregate before rounding",()=>assert.equal(cents(1n+1n),1n));
