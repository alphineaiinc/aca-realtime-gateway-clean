"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { PGlite } = require("@electric-sql/pglite");
const { measureTerminalOutcomes } = require("../src/analytics/terminalOutcomes");

const hash = value => createHash("sha256").update(value).digest("hex");
const options = { tenantId: 7, start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-12-01T00:00:00Z") };

test("terminal outcomes use isolated PostgreSQL cohorts and validated receipts", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE public.master_tenants(id integer PRIMARY KEY);
    INSERT INTO public.master_tenants VALUES (7), (9);
    CREATE TABLE public.voice_workflow_definitions(workflow_id text, version int, PRIMARY KEY(workflow_id, version));
    INSERT INTO public.voice_workflow_definitions VALUES ('fixture',1);
  `);
  const apply = file => db.exec(readFileSync(resolve(__dirname, "../migrations", file), "utf8"));

  await t.test("missing journal and pre-claim schema report unavailable", async () => {
    assert.equal(await measureTerminalOutcomes(db, options), null);
    await apply("009_customer_requests.sql");
    await apply("draft_aca_scheduling_recovery.sql");
    assert.equal(await measureTerminalOutcomes(db, options), null);
  });

  await apply("draft_aca_pilot_readiness.sql");
  await apply("draft_aca_pilot_dispatch_fence.sql");
  await apply("draft_aca_integrated_dispatch_acceptance.sql");

  async function insert({ serial, call = serial, tenantId = 7, operation = "cancel", status = "cancelled", receiptTenant = tenantId,
    schedule, quote, receiptDetails,
    created = "2026-11-01 00:00:00.000001+00", claimed = "2026-11-01 00:00:00.000002+00",
    resolved = "2026-11-01 00:00:00.000003+00" }) {
    const id = "00000000-0000-4000-8000-" + String(serial).padStart(12, "0");
    const callSid = "CA" + String(call).padStart(32, "0");
    const detailsHash = hash("fixture-details");
    const providerBinding = hash("fixture-provider");
    const idempotencyKey = hash(JSON.stringify([tenantId, callSid, operation]));
    const requestHash = hash(JSON.stringify([2, tenantId, callSid, operation, operation, "fixture", 1,
      detailsHash, null, schedule ? [schedule.instant, schedule.timeZone] : null,
      quote ? [quote.quoteId, quote.amount, quote.currency, quote.expiresAt, quote.requestHash] : null]));
    const payload = { receiptContextVersion: 2, id, tenantId, callSid, operation, intent: operation,
      workflowId: "fixture", workflowVersion: 1, detailsHash, providerBinding, idempotencyKey, requestHash, schedule, quote };
    const receipt = { tenantId: receiptTenant, operation, idempotencyKey, requestHash, status, receiptId: "fixture", ...receiptDetails };
    await db.query(`INSERT INTO public.aca_scheduling_transactions
      (id, tenant_id, call_sid, workflow_id, workflow_version, operation, idempotency_key, request_hash,
       provider_binding, payload, receipt, created_at, dispatch_claimed_at, resolved_at)
      VALUES ($1,$2,$3,'fixture',1,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, tenantId, callSid, operation, idempotencyKey, requestHash, providerBinding, JSON.stringify(payload),
      status ? receipt : null, created, claimed, status ? resolved : null]);
  }

  await t.test("same call SID stays tenant scoped; invalid and unclaimed receipts stay unknown", async () => {
    await insert({ serial: 1 });
    await insert({ serial: 2, call: 1, tenantId: 9, status: "rejected" });
    await insert({ serial: 3, receiptTenant: 9 });
    await insert({ serial: 4, claimed: null });
    await insert({ serial: 5, status: "rejected" });
    await insert({ serial: 6, status: null });
    const seven = await measureTerminalOutcomes(db, options);
    assert.equal(seven.transactions, 5);
    assert.deepEqual(seven.operations.cancel, { success: 1, rejected: 1, unknown: 3 });
    assert.equal(seven.operationalAcceptance, "hold");
    const nine = await measureTerminalOutcomes(db, { ...options, tenantId: 9 });
    assert.equal(nine.transactions, 1);
    assert.deepEqual(nine.operations.cancel, { success: 0, rejected: 1, unknown: 0 });
  });

  await t.test("microsecond order and exclusive cohort end govern terminal counts", async () => {
    await insert({ serial: 7, created: "2026-11-01 00:00:00.000003+00" });
    await insert({ serial: 8, resolved: "2026-11-01 00:00:00.000001+00" });
    await insert({ serial: 9, resolved: "2026-11-30 23:59:59.999999+00" });
    await insert({ serial: 10, resolved: "2026-12-01 00:00:00+00" });
    await insert({ serial: 11, created: "2026-12-01 00:00:00+00", claimed: null, status: null });
    const result = await measureTerminalOutcomes(db, options);
    assert.equal(result.transactions, 9);
    assert.deepEqual(result.operations.cancel, { success: 2, rejected: 1, unknown: 6 });
  });

  await t.test("book and reschedule require matching quote and schedule evidence", async () => {
    const quote = { quoteId: "fixture-quote", amount: "40.00", currency: "CAD",
      expiresAt: Date.parse("2026-11-02T00:00:00Z"), requestHash: hash("fixture-quote") };
    const booking = { quoteId: quote.quoteId, amount: quote.amount, currency: quote.currency,
      bookingId: "fixture-booking" };
    await insert({ serial: 12, operation: "book", status: "booked", quote, receiptDetails: booking });
    await insert({ serial: 13, operation: "book", status: "booked", quote,
      receiptDetails: { ...booking, amount: "41.00" } });

    const schedule = { instant: "2026-11-02T15:00:00.000Z", timeZone: "America/Toronto" };
    await insert({ serial: 14, operation: "reschedule", status: "rescheduled", schedule,
      receiptDetails: { schedule } });
    await insert({ serial: 15, operation: "reschedule", status: "rescheduled", schedule,
      receiptDetails: { schedule: { ...schedule, instant: "2026-11-02T16:00:00.000Z" } } });
    const result = await measureTerminalOutcomes(db, options);
    assert.deepEqual(result.operations.book, { success: 1, rejected: 0, unknown: 1 });
    assert.deepEqual(result.operations.reschedule, { success: 1, rejected: 0, unknown: 1 });
  });

  await t.test("a database role without journal access sees unavailable outcomes", async () => {
    await db.exec("CREATE ROLE fixture_reader; SET ROLE fixture_reader;");
    try {
      assert.equal(await measureTerminalOutcomes(db, options), null);
    } finally {
      await db.exec("RESET ROLE;");
    }
  });
});
