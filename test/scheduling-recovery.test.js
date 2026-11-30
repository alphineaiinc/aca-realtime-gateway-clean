"use strict";

const assert = require("node:assert/strict");
const { test, before, after } = require("node:test");
const fs = require("node:fs");
const fsPromises = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const jwt = require("jsonwebtoken");
const { PGlite } = require("@electric-sql/pglite");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { createSchedulingRecovery } = require("../src/voice/schedulingRecovery");
const { prepareSchedulingRequest, dispatchSchedulingReceipt } = require("../src/voice/schedulingProvider");

const slots = { reference: "fixture-booking", date: "2026-12-05", time: "14:00" };
const ids = [7, 9];
const schema = {
  cluster_id: "recovery_fixture", version: 1, scheduling: { timeZone: "America/Toronto" },
  slot_definitions: { reference: { type: "string" }, date: { type: "date" }, time: { type: "time" } },
  intents: [
    { intent: "book", scheduling: { operation: "book" }, required_slots: ["date", "time"] },
    { intent: "cancel", scheduling: { operation: "cancel", reference_slot: "reference" }, required_slots: ["reference"] },
    { intent: "reschedule", scheduling: { operation: "reschedule", reference_slot: "reference" }, required_slots: ["reference", "date", "time"] },
  ].map(intent => ({ ...intent, optional_slots: [], confirmation_slots: intent.required_slots })),
  intake_profile: { required: ["reference", "date", "time"], optional: [], slotQuestions: { reference: "What reference?", date: "What date?", time: "What time?" } },
};
const endpoints = JSON.stringify({ 7: "https://seven.example.test/recovery", 9: "https://nine.example.test/recovery" });
const resolve = createTenantResolver({ query: async (sql, [key]) => ({
  rows: sql.includes("tenant_phone_numbers") ? [{ tenant_id: Number(key.at(-1)), is_active: true }] : [{
    workflow_id: schema.cluster_id, workflow_version: schema.version, is_active: true, definition_active: true, schema_json: schema,
  }],
}) });
const contextFor = (n, tenant = 7) => resolve({
  calledNumber: "+1416555010" + tenant, callSid: "CA" + String(n).padStart(32, "0"),
});

async function seed(db) {
  await db.exec("CREATE TABLE public.master_tenants (id INTEGER PRIMARY KEY); INSERT INTO master_tenants VALUES (7), (9)");
  for (const name of ["007_secure_voice_routing.sql", "009_customer_requests.sql", "draft_aca_scheduling_recovery.sql",
    "draft_aca_pilot_readiness.sql", "draft_aca_pilot_dispatch_fence.sql", "draft_aca_integrated_dispatch_acceptance.sql", "draft_aca_rb06_scheduling_execution.sql"]) {
    await db.exec(fs.readFileSync(path.join(__dirname, "../migrations", name), "utf8"));
  }
  await db.query("INSERT INTO voice_workflow_definitions VALUES ($1,1,$2,true)", [schema.cluster_id, JSON.stringify(schema)]);
}

const providerOptions = (fetch) => ({
  readinessQuery: async () => ({ rows: [{ has_revisions: false, has_enrollments: false }] }),
  env: { ACA_SCHEDULING_PROVIDER_ENDPOINTS: endpoints },
  fetchImpl: (url, options) => fetch(url, JSON.parse(options.body)),
});
function service(db, fetch, overrides = {}) {
  return createSchedulingRecovery({
    query: (...args) => db.query(...args),
    transact: (work) => db.transaction(tx => work((...args) => tx.query(...args))),
    providerOptions: providerOptions(fetch),
    ...overrides,
  });
}
function receipt(request, status, fields) {
  return new Response(JSON.stringify({
    tenantId: request.tenantId, operation: request.mutationOperation ?? request.operation,
    requestHash: request.requestHash, idempotencyKey: request.idempotencyKey,
    receiptId: "synthetic-receipt", status, schedule: request.schedule, ...fields,
  }));
}
async function booking(context) {
  const request = prepareSchedulingRequest(context, "book", slots);
  const quote = { quoteId: "synthetic-quote", currency: "CAD", amount: "24.50", expiresAt: Date.now() + 70_000 };
  const outcome = await dispatchSchedulingReceipt(context, request, providerOptions(() => receipt(request, "available", quote)));
  return prepareSchedulingRequest(context, "book", slots, outcome.quote);
}

let db;
before(async () => { db = new PGlite(); await seed(db); });
after(async () => { await db?.close(); });

test("durable recovery reopens persisted booking, cancellation and rescheduling without replaying mutations", async () => {
  const directory = await fsPromises.mkdtemp(path.join(os.tmpdir(), "aca-recovery-synthetic-"));
  let disk = new PGlite(directory);
  const contexts = await Promise.all([1, 2, 3].map(n => contextFor(n)));
  const requests = [await booking(contexts[0]), prepareSchedulingRequest(contexts[1], "cancel", slots),
    prepareSchedulingRequest(contexts[2], "reschedule", slots)];
  const accepted = new Map();
  try {
    await seed(disk);
    const first = service(disk, (_url, input) => {
      assert.notEqual(input.operation, "reconcile");
      assert.ok(!accepted.has(input.idempotencyKey));
      accepted.set(input.idempotencyKey, input);
      // The provider commits, but the process never sees the acknowledgement.
      throw new Error("synthetic disconnected transport");
    });
    for (const [index, request] of requests.entries()) {
      assert.equal((await first.submit(contexts[index], request)).status, "unconfirmed");
    }
    await disk.close();
    disk = new PGlite(directory);
    const lookups = [];
    const restarted = service(disk, (url, lookup) => {
      lookups.push(lookup);
      assert.equal(url.hostname, "seven.example.test");
      assert.equal(lookup.operation, "reconcile");
      assert.ok(!Object.hasOwn(lookup, "details"));
      const stored = accepted.get(lookup.idempotencyKey);
      assert.equal(lookup.requestHash, stored.requestHash);
      const terminal = { book: "booked", cancel: "cancelled", reschedule: "rescheduled" }[stored.operation];
      const bookingFields = stored.quote ? { ...stored.quote, requestHash: lookup.requestHash, bookingId: "synthetic-booking" } : {};
      delete bookingFields.expiresAt;
      return receipt(lookup, terminal, { ...bookingFields, schedule: stored.schedule });
    });
    const rows = await restarted.list(7);
    assert.equal(rows.length, 3);
    assert.ok(rows.every(row => row.status === "unconfirmed" && !Object.hasOwn(row, "payload")));
    let mismatchedEndpointCalls = 0;
    const changedConfig = service(disk, null, { providerOptions: {
      env: { ACA_SCHEDULING_PROVIDER_ENDPOINTS: '{"7":"https://moved.example.test/recovery"}' },
      fetchImpl: () => { mismatchedEndpointCalls++; },
    } });
    assert.equal((await changedConfig.reconcile(7, rows[0].id)).status, "unconfirmed");
    assert.equal(mismatchedEndpointCalls, 0);
    assert.deepEqual(await restarted.list(9), []);
    assert.equal(await restarted.reconcile(9, rows[0].id), null);
    assert.equal(await restarted.escalate(9, rows[0].id), null);
    assert.equal(lookups.length, 0);
    for (const expected of ["booked", "cancelled", "rescheduled"]) {
      const operation = { booked: "book", cancelled: "cancel", rescheduled: "reschedule" }[expected];
      const row = rows.find(entry => entry.operation === operation);
      assert.equal((await restarted.reconcile(7, row.id)).status, expected);
      assert.equal((await restarted.reconcile(7, row.id)).status, expected);
    }
    const stored = await disk.query("SELECT payload, receipt FROM aca_scheduling_transactions");
    for (const { payload, receipt: terminal } of stored.rows) {
      const original = accepted.get(terminal.idempotencyKey);
      const context = JSON.parse(payload);
      assert.equal(context.receiptContextVersion, 2);
      assert.equal(context.requestHash, original.requestHash);
      assert.equal(context.idempotencyKey, original.idempotencyKey);
      assert.equal(Object.hasOwn(context, "details"), false);
      assert.equal(terminal.requestHash, original.requestHash);
      assert.equal(terminal.receiptId, "synthetic-receipt");
    }
    assert.equal(accepted.size, 3);
    assert.equal(lookups.length, 3);
  } finally {
    await disk.close();
    await fsPromises.rm(directory, { recursive: true, force: true });
  }
});

test("durable recovery admits a single mutation and atomically queues only a review after ambiguity", async () => {
  const context = await contextFor(11);
  const request = prepareSchedulingRequest(context, "cancel", slots);
  let finish;
  let started;
  const dispatched = new Promise(resolve => { started = resolve; });
  let mutations = 0;
  const recovery = service(db, async (_url, input) => {
    if (input.operation === "reconcile") return receipt(input, "cancelled", { requestHash: "mismatched" });
    mutations++;
    started();
    await new Promise(resolve => { finish = resolve; });
    return new Response(null, { status: 202 });
  });
  function ordinaryRequest() { return recovery.saveRequest(context, "cancel", slots); }
  const first = recovery.submit(context, request);
  await dispatched;
  const second = recovery.submit(context, request);
  // Embedded PostgreSQL serializes transactions on one connection.
  finish();
  assert.equal((await first).status, "unconfirmed");
  assert.equal((await second).status, "unconfirmed");
  await assert.rejects(ordinaryRequest, /SCHEDULING_REVIEW_REQUIRED/);
  assert.equal((await recovery.submit(context, prepareSchedulingRequest(context, "reschedule", slots))).status, "unconfirmed");
  const transaction = (await recovery.list(7)).find(row => row.operation === "cancel");
  const escalations = await Promise.all([recovery.escalateCall(context, "cancel"), recovery.escalate(7, transaction.id)]);
  assert.ok(escalations.every(result => result.status === "review_requested"));
  await assert.rejects(ordinaryRequest, /SCHEDULING_REVIEW_REQUIRED/);
  const { rows } = await db.query(`SELECT r.intent,r.details,o.delivered_at,t.receipt
    FROM aca_scheduling_transactions t JOIN aca_customer_requests r
      ON t.review_request_id=r.id AND t.tenant_id=r.tenant_id
    JOIN aca_request_outbox o ON r.id=o.request_id AND r.tenant_id=o.tenant_id
    WHERE t.id=$1`, [transaction.id]);
  assert.deepEqual(rows, [{ intent: "scheduling_recovery_review", delivered_at: null, receipt: null, details: {
    transaction_id: transaction.id, provider_reference: request.idempotencyKey,
    operation: "cancel", instruction: "Verify outcome only. Do not repeat the transaction.",
  } }]);
  assert.equal(mutations, 1);
});

test("durable recovery fails closed on database outages and lost database acknowledgements", async () => {
  const context = await contextFor(21, 9);
  const request = prepareSchedulingRequest(context, "cancel", slots);
  let calls = 0;
  const fetch = (_url, input) => {
    calls++;
    assert.equal(input.operation, "reconcile");
    return receipt(input, "pending");
  };
  const outage = () => { throw new Error("synthetic database unavailable"); };
  const unavailable = service(db, fetch, { transact: outage, query: outage });
  assert.equal((await unavailable.submit(context, request)).status, "unconfirmed");
  await assert.rejects(() => unavailable.saveRequest(context, "cancel", slots), /unavailable/);
  await assert.rejects(() => unavailable.escalateCall(context, "cancel"), /unavailable/);
  assert.equal(calls, 0);
  const lostCommit = service(db, fetch, {
    transact: async (work) => {
      await db.transaction(tx => work((...args) => tx.query(...args)));
      throw new Error("synthetic lost reservation acknowledgement");
    },
  });
  assert.equal((await lostCommit.submit(context, request)).status, "unconfirmed");
  assert.equal(calls, 0);
  const restored = service(db, fetch);
  assert.equal((await restored.submit(context, request)).status, "unconfirmed");
  assert.equal(calls, 0, "a reservation without an acknowledged dispatch claim cannot be reconciled");

  const next = await contextFor(22, 9);
  const nextRequest = prepareSchedulingRequest(next, "cancel", slots);
  let mutations = 0;
  const success = (_url, input) => {
    if (input.operation !== "reconcile") mutations++;
    return receipt(input, "cancelled");
  };
  const receiptOutage = service(db, success, {
    transact: work => db.transaction(tx => work((text, values) =>
      text.includes("SET receipt=") ? outage() : tx.query(text, values))),
  });
  assert.equal((await receiptOutage.submit(next, nextRequest)).status, "unconfirmed");
  const repaired = service(db, success);
  assert.equal((await repaired.submit(next, nextRequest)).status, "cancelled");
  assert.equal(mutations, 1);
});

function loadIsolated(relative, mocks, env) {
  const filename = path.join(__dirname, "..", relative);
  const actual = createRequire(filename);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module, exports: module.exports, process: { env },
    require: name => Object.hasOwn(mocks, name) ? mocks[name] : actual(name),
  }, { filename });
  return module.exports;
}

test("voice confirmation uses durable lookup and explicit escalation, with recovery inactive by default", async () => {
  const context = await contextFor(31);
  const request = prepareSchedulingRequest(context, "cancel", slots);
  const calls = [];
  let resolved = false;
  const recovery = service(db, (_url, input) => {
    calls.push(input.operation);
    return input.operation === "reconcile" && resolved ? receipt(input, "cancelled") : new Response(null, { status: 503 });
  });
  const voice = loadIsolated("src/voice/schedulingTurn.js", { "./schedulingRecovery": recovery },
    { ACA_SCHEDULING_RECOVERY_ENABLED: "true" });
  const session = { routingContext: context, schedulingTurn: { request } };
  assert.equal((await voice.confirmSchedulingTurn(session, "yes")).replyType, "scheduling_unconfirmed");
  assert.equal((await voice.confirmSchedulingTurn(session, "send to staff")).replyType, "scheduling_recovery_review");
  assert.equal((await voice.confirmSchedulingTurn(session, "no")).replyType, "scheduling_unconfirmed");
  resolved = true;
  assert.equal((await voice.confirmSchedulingTurn(session, "yes")).replyType, "scheduling_cancelled");
  assert.deepEqual(calls, ["cancel", "reconcile", "reconcile"]);

  const inactive = loadIsolated("src/voice/schedulingTurn.js", {
    "./schedulingProvider": { dispatchSchedulingRequest: async () => "cancelled" },
    "./schedulingRecovery": { submit: () => assert.fail("recovery is disabled by default") },
  }, {});
  assert.equal((await inactive.confirmSchedulingTurn({ routingContext: context, schedulingTurn: { request } }, "yes")).replyType,
    "scheduling_not_configured");
});

test("verified staff route isolates transactions and fails closed when recovery is unavailable", async () => {
  const target = await contextFor(41);
  const transaction = prepareSchedulingRequest(target, "cancel", slots);
  const recovery = service(db, (_url, input) => receipt(input, input.operation === "cancel" ? "cancelled" : "rescheduled"));
  assert.equal((await recovery.submit(target, transaction)).status, "cancelled");
  assert.equal((await recovery.submit(target, prepareSchedulingRequest(target, "reschedule", slots))).status, "rescheduled");
  const id = (await db.query("SELECT id FROM aca_scheduling_transactions WHERE call_sid=$1 AND operation='cancel'",
    [target.callSid])).rows[0].id;
  let enabled = true;
  let databaseAvailable = true;
  const secret = "synthetic-only-recovery-verified-business-key";
  const router = loadIsolated("src/routes/tenant.js", {
    "../db/pool": { query: async (_sql, values) => ({ rows: ids.includes(values[1]) ? [{}] : [] }) },
    "../security/ingressLimit": { ingressLimit: () => (_req, _res, next) => next() },
    "../voice/schedulingRecovery": {
      enabled: () => enabled,
      reconcile: (tenant, tx) => {
        if (!databaseAvailable) throw new Error("synthetic database outage");
        return recovery.reconcile(tenant, tx);
      },
    },
  }, { JWT_SECRET: secret });
  const route = router.stack.find(layer => layer.route?.path === "/scheduling-transactions/:id/reconcile").route;
  async function invoke(tenant, body) {
    const req = {
      params: { id }, body,
      headers: { authorization: "Bearer " + jwt.sign({ tenant_id: tenant, purpose: "verified_business" }, secret,
        { subject: "staff@example.test", issuer: "alphine-ai", audience: "aca-business" }) },
    };
    const res = { code: 200, status(code) { this.code = code; return this; }, json(value) { this.body = value; }, set() {} };
    let action;
    await route.stack.at(-2).handle(req, res, () => { action = route.stack.at(-1).handle(req, res); });
    await action;
    return res;
  }
  assert.equal((await invoke(9, { tenantId: 7 })).code, 404);
  assert.equal((await invoke(7, {})).body.status, "cancelled");
  databaseAvailable = false;
  assert.equal((await invoke(7, {})).code, 503);
  enabled = false;
  assert.equal((await invoke(7, {})).code, 503);
});
