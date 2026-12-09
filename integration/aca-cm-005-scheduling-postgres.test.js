"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { Pool } = require("pg");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { createSchedulingRecovery } = require("../src/voice/schedulingRecovery");
const { describeSchedulingEndpoint, dispatchSchedulingReceipt, prepareSchedulingRequest, receiptFenceVersion } =
  require("../src/voice/schedulingProvider");
const { createSchedulingProviderFence } = require("../src/voice/schedulingProviderFence");

const tenant = 7;
const endpoint = "https://fixture-scheduling.example.test/original";
const movedEndpoint = "https://fixture-scheduling.example.test/replacement";
const envFor = url => ({ ACA_SCHEDULING_PROVIDER_ENDPOINTS: JSON.stringify({ [tenant]: url }) });
const schema = {
  cluster_id: "cm005_fixture", version: 1,
  slot_definitions: { reference: { type: "string" }, date: { type: "date" } },
  intents: [
    { intent: "book", scheduling: { operation: "book" }, required_slots: ["date"] },
    { intent: "cancel", scheduling: { operation: "cancel", reference_slot: "reference" }, required_slots: ["reference"] },
  ].map(intent => ({ ...intent, optional_slots: [], confirmation_slots: intent.required_slots })),
  intake_profile: { required: ["reference", "date"], optional: [], slotQuestions: { reference: "Reference?", date: "Date?" } },
};
const resolve = createTenantResolver({ query: async sql => ({
  rows: sql.includes("tenant_phone_numbers") ? [{ tenant_id: tenant, is_active: true }] : [{
    workflow_id: schema.cluster_id, workflow_version: 1, is_active: true, definition_active: true, schema_json: schema,
  }],
}) });
const contextFor = number => resolve({ calledNumber: "+14165550107", callSid: "CA" + String(number).padStart(32, "0") });

let dir, pgCtl, started, pool;
before(async () => {
  const bin = process.env.ACA_CM005_PG_BIN;
  assert.ok(bin, "Set ACA_CM005_PG_BIN to a local PostgreSQL 17 bin directory");
  pgCtl = path.join(bin, "pg_ctl");
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "aca-cm005-"));
  const data = path.join(dir, "data");
  execFileSync(path.join(bin, "initdb"), ["-D", data, "-U", "fixture_admin", "--auth=trust", "--no-locale"], { stdio: "pipe" });
  execFileSync(pgCtl, ["-D", data, "-l", path.join(dir, "postgres.log"), "-o",
    "-c listen_addresses='' -p 5432 -k " + dir, "-w", "start"], { stdio: "pipe" });
  started = true;
  pool = new Pool({ host: dir, port: 5432, user: "fixture_admin", database: "postgres", ssl: false });
  await pool.query("CREATE TABLE public.master_tenants (id INTEGER PRIMARY KEY); INSERT INTO master_tenants VALUES (7)");
  for (const name of ["007_secure_voice_routing.sql", "009_customer_requests.sql", "draft_aca_scheduling_recovery.sql",
    "draft_aca_pilot_readiness.sql", "draft_aca_pilot_dispatch_fence.sql", "draft_aca_integrated_dispatch_acceptance.sql"]) {
    await pool.query(fs.readFileSync(path.join(__dirname, "../migrations", name), "utf8"));
  }
  await pool.query("INSERT INTO voice_workflow_definitions VALUES ($1,1,$2,true)", [schema.cluster_id, JSON.stringify(schema)]);
});

after(async () => {
  await pool?.end();
  if (started) execFileSync(pgCtl, ["-D", path.join(dir, "data"), "-m", "fast", "-w", "stop"], { stdio: "pipe" });
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

async function transact(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client.query.bind(client));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const recovery = (providerOptions, tx = transact) =>
  createSchedulingRecovery({ query: pool.query.bind(pool), transact: tx, providerOptions });

test("confirmed booking stays on the quote endpoint across direct dispatch and durable reservation", async () => {
  const context = await contextFor(501);
  const slots = { date: "2026-12-10" };
  const calls = [];
  const options = {
    env: envFor(endpoint),
    readinessQuery: pool.query.bind(pool),
    readinessPool: pool,
    fetchImpl: (url, options) => {
      const request = JSON.parse(options.body);
      calls.push([url.href, request.operation]);
      const { tenantId, operation, idempotencyKey, requestHash } = request;
      const fields = operation === "quote" ? { status: "available", quoteId: "fixture-quote", amount: "24.50",
        currency: "CAD", expiresAt: Date.now() + 60_000 } : { status: "booked", quoteId: request.quote.quoteId,
        bookingId: "fixture-booking", amount: request.quote.amount, currency: request.quote.currency };
      return new Response(JSON.stringify({ tenantId, operation, idempotencyKey, requestHash, receiptId: "fixture-receipt", ...fields }));
    },
  };
  const price = await dispatchSchedulingReceipt(context, prepareSchedulingRequest(context, "book", slots), options);
  assert.equal(price.status, "available");
  const booking = prepareSchedulingRequest(context, "book", slots, price.quote);

  const rotated = { ...options, env: envFor(movedEndpoint) };
  assert.equal((await dispatchSchedulingReceipt(context, booking, rotated)).status, "not_configured");
  assert.equal((await recovery(rotated).submit(context, booking)).status, "not_configured");
  assert.deepEqual(calls, [[endpoint, "quote"]]);
  assert.equal((await pool.query("SELECT 1 FROM aca_scheduling_transactions WHERE call_sid=$1", [context.callSid])).rowCount, 0);

  const replacementPrice = await dispatchSchedulingReceipt(context, prepareSchedulingRequest(context, "book", slots), rotated);
  const replacementBooking = prepareSchedulingRequest(context, "book", slots, replacementPrice.quote);
  assert.equal((await recovery(rotated).submit(context, replacementBooking)).status, "booked");
  assert.deepEqual(calls, [[endpoint, "quote"], [movedEndpoint, "quote"], [movedEndpoint, "book"]]);
});

test("committed staff review fences a later mutation both before and after dispatch claim", async () => {
  for (const pauseAfter of [1, 2]) {
    const context = await contextFor(510 + pauseAfter);
    const request = prepareSchedulingRequest(context, "cancel", { reference: "fixture-reference" });
    const wire = [];
    const providerOptions = { env: envFor(endpoint), fetchImpl: (_url, { body }) => {
      wire.push(JSON.parse(body).operation);
      return new Response(null, { status: 202 });
    } };
    const observer = recovery(providerOptions);
    let transactions = 0;
    let queued;
    const writer = recovery(providerOptions, async work => {
      const result = await transact(work);
      if (++transactions === pauseAfter) {
        const row = (await pool.query("SELECT id FROM aca_scheduling_transactions WHERE call_sid=$1", [context.callSid])).rows[0];
        queued = await observer.escalate(tenant, row.id);
      }
      return result;
    });
    assert.equal((await writer.submit(context, request)).status, "unconfirmed");
    assert.equal(queued.status, "review_requested");
    const result = (await pool.query(
      "SELECT dispatch_claimed_at,review_request_id FROM aca_scheduling_transactions WHERE call_sid=$1", [context.callSid])).rows[0];
    assert.equal(Boolean(result.dispatch_claimed_at), pauseAfter === 2);
    assert.ok(result.review_request_id);
    assert.deepEqual(wire, pauseAfter === 2 ? ["reconcile"] : []);
    assert.equal((await pool.query("SELECT 1 FROM aca_customer_requests WHERE call_sid=$1", [context.callSid])).rowCount, 1);
  }
});

test("provider reconciliation rejects extra caller fields before looking up a receipt", async () => {
  const binding = describeSchedulingEndpoint(tenant, envFor(endpoint));
  let queries = 0;
  const hash = "a".repeat(64);
  const key = "b".repeat(64);
  const expected = { status: "cancelled" };
  const handle = createSchedulingProviderFence({
    providerBinding: binding,
    query: async (_sql, values) => {
      queries++;
      assert.deepEqual(values, [tenant, binding, key]);
      return { rows: [{ operation: "cancel", request_hash: hash, receipt: expected }] };
    },
    transact() { assert.fail("reconciliation cannot start a write transaction"); },
  });
  const lookup = { tenantId: tenant, operation: "reconcile", mutationOperation: "cancel", requestHash: hash,
    idempotencyKey: key, fenceVersion: receiptFenceVersion, providerBinding: binding };
  assert.equal(await handle(tenant, { ...lookup, details: { contact: "synthetic-only" } }, key), null);
  assert.equal(await handle(tenant, { ...lookup, callSid: "synthetic-caller" }, key), null);
  assert.equal(queries, 0);
  assert.deepEqual(await handle(tenant, lookup, key), expected);
  assert.equal(queries, 1);
});
