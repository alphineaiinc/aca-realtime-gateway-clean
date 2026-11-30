"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { prepareSchedulingRequest, dispatchSchedulingReceipt } = require("../src/voice/schedulingProvider");

const workflow = timeZone => ({
  cluster_id: "zone_fixture", version: 1,
  ...(timeZone === undefined ? {} : { scheduling: { timeZone } }),
  slot_definitions: { date: { type: "date" }, time: { type: "time" } },
  intents: [{ intent: "availability", required_slots: ["date", "time"], optional_slots: [],
    confirmation_slots: ["date", "time"], scheduling: { operation: "availability" } }],
  intake_profile: { required: ["date", "time"], optional: [], slotQuestions: { date: "Which date?", time: "What time?" } },
});
const zones = new Map([[7, "America/Toronto"], [8, "Europe/London"], [9, "+02:00"]]);
const resolve = createTenantResolver({ query: async (sql, [key]) => ({
  rows: sql.includes("tenant_phone_numbers") ? [{ tenant_id: Number(key.at(-1)), is_active: true }] :
    [{ workflow_id: "zone_fixture", workflow_version: 1, is_active: true, definition_active: true,
      schema_json: workflow(zones.get(key)) }],
}) });
const get = n => resolve({ calledNumber: "+1416555010" + n, callSid: "CA_test" });
const request = (context, date, time) => prepareSchedulingRequest(context, "availability",
  { date, time, timeZone: "Pacific/Auckland" });

test("verified timezone supplies one deterministic instant and binds the exact provider request", async () => {
  const toronto = await get(7);
  const london = await get(8);
  const local = request(toronto, "2027-1-3", "2:15 pm");
  assert.deepEqual(local.schedule, { instant: "2027-01-03T19:15:00.000Z", timeZone: "America/Toronto" });
  assert.deepEqual(request(london, "2027-1-3", "2:15 pm").schedule,
    { instant: "2027-01-03T14:15:00.000Z", timeZone: "Europe/London" });
  assert.deepEqual(local.details, { date: "2027-1-3", time: "2:15 pm" });

  const options = {
    env: { ACA_SCHEDULING_PROVIDER_ENDPOINTS: '{"7":"https://seven.example.test/schedule"}' },
    readinessQuery: async () => ({ rows: [{ has_revisions: false, has_enrollments: false }] }),
    fetchImpl: (_url, { body }) => {
      assert.deepEqual(JSON.parse(body), local);
      const { requestHash, idempotencyKey, ...payload } = JSON.parse(body);
      assert.equal(requestHash, createHash("sha256").update(JSON.stringify(payload)).digest("hex"));
      return new Response(JSON.stringify({
        tenantId: 7, operation: "availability", requestHash, idempotencyKey, receiptId: "synthetic-time", status: "available",
      }));
    },
  };
  assert.equal((await dispatchSchedulingReceipt(toronto, local, options)).status, "available");
  assert.equal((await dispatchSchedulingReceipt(london, local, options)).status, "unconfirmed");
  const changed = { ...local, schedule: { ...local.schedule, instant: "2027-01-03T14:15:00.000Z" } };
  assert.equal((await dispatchSchedulingReceipt(toronto, changed, options)).status, "unconfirmed");
});

test("DST gaps, repeated clocks, invalid zones and missing zones stop provider preparation", async () => {
  const toronto = await get(7);
  for (const [date, time] of [["2027-03-14", "02:30"], ["2027-11-07", "01:30"], ["03/04/2027", "14:30"],
    ["2027-02-29", "14:30"], ["2027-04-03", "2"]]) {
    assert.throws(() => request(toronto, date, time), /SCHEDULING_LOCAL_TIME_UNRESOLVED/);
  }
  assert.equal((await get(9)).reason, "INVALID_WORKFLOW_SCHEMA");
  const missing = await get(6);
  assert.throws(() => request(missing, "2027-01-03", "14:15"), /SCHEDULING_TIME_ZONE_UNAVAILABLE/);
});
