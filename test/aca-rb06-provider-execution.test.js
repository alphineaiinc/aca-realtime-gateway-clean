"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { isAbsolute } = require("node:path");
const { compileFunction } = require("node:vm");
const { Pool } = require("pg");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { createSchedulingRecovery } = require("../src/voice/schedulingRecovery");
const { prepareSchedulingRequest, dispatchSchedulingReceipt, reconcileSchedulingReceipt } = require("../src/voice/schedulingProvider");

const socket = process.env.ACA_RB06_FIXTURE_SOCKET;
const endpoint = "https://seven.example.test/scheduling";
const env = { ACA_SCHEDULING_RECOVERY_ENABLED: "true", ACA_SCHEDULING_PROVIDER_ENDPOINTS: JSON.stringify({ 7: endpoint }) };
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const schema = {
  cluster_id: "rb06_fixture", version: 1, scheduling: { timeZone: "America/Toronto" },
  slot_definitions: { date: { type: "date" }, time: { type: "time" }, reference: { type: "string" } },
  intents: [
    { intent: "book", scheduling: { operation: "book" }, required_slots: ["date", "time"] },
    { intent: "reschedule", scheduling: { operation: "reschedule", reference_slot: "reference" },
      required_slots: ["reference", "date", "time"] },
  ].map(intent => ({ ...intent, optional_slots: [], confirmation_slots: intent.required_slots })),
  intake_profile: { required: ["reference", "date", "time"], optional: [],
    slotQuestions: { reference: "Which reference?", date: "Which date?", time: "Which time?" } },
};
const details = { reference: "synthetic-private-reference", date: "2027-01-12", time: "14:00" };
const resolve = createTenantResolver({ query: async sql => ({ rows: sql.includes("tenant_phone_numbers")
  ? [{ tenant_id: 7, is_active: true }]
  : [{ workflow_id: schema.cluster_id, workflow_version: 1, is_active: true, definition_active: true, schema_json: schema }] }) });
const contextFor = index => resolve({ calledNumber: "+14165550107", callSid: "CA" + String(index).padStart(32, "0") });

function wireDigest(body) {
  const s = body.schedule;
  const q = body.quote;
  return digest([2, body.tenantId, body.callSid, body.operation, body.intent, body.workflowId, body.workflowVersion,
    digest(body.details), body.referenceSlot ?? null, s ? [s.instant, s.timeZone] : null,
    q ? [q.quoteId, q.amount, q.currency, q.expiresAt, q.requestHash] : null]);
}

function fixtureProvider(db, decide = () => "rejected") {
  return async (url, options) => {
    assert.equal(url.href, endpoint);
    const body = JSON.parse(options.body);
    if (body.tenantId !== 7 || options.headers["idempotency-key"] !== body.idempotencyKey) return new Response(null, { status: 409 });
    if (body.operation === "quote") {
      return Response.json({ ...body, status: "available", receiptId: "q1", quoteId: "q1",
        amount: "24.00", currency: "CAD", expiresAt: Date.now() + 60000 });
    }
    const operation = body.mutationOperation ?? body.operation;
    if (body.operation !== "reconcile") {
      if (body.requestDigestVersion !== 2 || wireDigest(body) !== body.requestHash ||
          digest([body.tenantId, body.callSid, body.operation]) !== body.idempotencyKey) {
        return new Response(null, { status: 409 });
      }
      const status = decide(body);
      const receipt = { tenantId: body.tenantId, operation, requestHash: body.requestHash,
        idempotencyKey: body.idempotencyKey, receiptId: "terminal-fixture", status,
        ...(status !== "rejected" ? { schedule: body.schedule } : {}),
        ...(body.quote ? { quoteId: body.quote.quoteId } : {}),
        ...(status === "booked" ? { amount: body.quote.amount, currency: body.quote.currency, bookingId: "booking-fixture" } : {}) };
      await db.query(`INSERT INTO public.rb06_provider_transactions VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (tenant_id,mutation_key) DO NOTHING`,
      [body.tenantId, body.idempotencyKey, body.requestHash, operation, JSON.stringify(receipt)]);
    }
    const { rows: [row] } = await db.query(`SELECT request_hash,operation,receipt FROM public.rb06_provider_transactions
      WHERE tenant_id=$1 AND mutation_key=$2`, [body.tenantId, body.idempotencyKey]);
    if (!row) return new Response(null, { status: 404 });
    return row.request_hash === body.requestHash && row.operation === operation
      ? Response.json(row.receipt) : new Response(null, { status: 409 });
  };
}

const wire = (fetchImpl, body) => fetchImpl(new URL(endpoint), {
  body: JSON.stringify(body), headers: { "idempotency-key": body.idempotencyKey },
});

function voiceFor(recovery, runtimeEnv = env) {
  const file = require.resolve("../src/voice/schedulingTurn");
  const local = createRequire(file);
  const mod = { exports: {} };
  compileFunction(readFileSync(file, "utf8"), ["require", "module", "process"], { filename: file })(
    name => name === "./schedulingRecovery" ? recovery : local(name), mod, { env: runtimeEnv });
  return mod.exports;
}

test("RB06 isolated durable scheduling execution", { skip: !socket }, async t => {
  assert.ok(isAbsolute(socket));
  const config = { host: socket, port: 55433, user: "aca_fixture_operator", password: "", ssl: false,
    database: "postgres", statement_timeout: 10000 };
  const database = "rb06_fixture_" + randomBytes(8).toString("hex");
  const control = new Pool(config);
  try { await control.query("CREATE DATABASE " + database); }
  finally { await control.end(); }
  const open = () => new Pool({ ...config, database });
  const db = open();
  let providerDb = open();
  t.after(async () => { await Promise.all([db.end(), providerDb.end()]); });
  await db.query("CREATE TABLE public.master_tenants (id integer PRIMARY KEY); INSERT INTO public.master_tenants VALUES (7)");
  for (const migration of ["007_secure_voice_routing.sql", "009_customer_requests.sql", "draft_aca_scheduling_recovery.sql",
    "draft_aca_pilot_readiness.sql", "draft_aca_pilot_dispatch_fence.sql", "draft_aca_integrated_dispatch_acceptance.sql"]) {
    await db.query(readFileSync("migrations/" + migration, "utf8"));
  }
  await db.query("INSERT INTO public.voice_workflow_definitions VALUES ($1,1,$2,true)", [schema.cluster_id, JSON.stringify(schema)]);
  await providerDb.query(`CREATE TABLE public.rb06_provider_transactions (
    tenant_id integer NOT NULL, mutation_key text NOT NULL, request_hash text NOT NULL,
    operation text NOT NULL, receipt jsonb NOT NULL, PRIMARY KEY (tenant_id, mutation_key))`);

  const providerOptions = fetchImpl => ({ env, fetchImpl, readinessQuery: db.query.bind(db), readinessPool: db });
  function service(fetchImpl, { runQuery, signal, journal = db } = {}) {
    return createSchedulingRecovery({
      query: journal.query.bind(journal), providerOptions: providerOptions(fetchImpl),
      transact: async work => {
        const client = await journal.connect();
        try {
          await client.query("BEGIN");
          const result = await work((sql, values) => runQuery
            ? runQuery(client, sql, values) : client.query(sql, values), signal);
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally { client.release(); }
      },
    });
  }
  const rowFor = async context => (await db.query(
    "SELECT * FROM public.aca_scheduling_transactions WHERE call_sid=$1", [context.callSid])).rows[0];

  await t.test("missing migration or durable claim blocks mutation dispatch and leaves voice unconfirmed after ambiguity", async () => {
    const context = await contextFor(1);
    const request = prepareSchedulingRequest(context, "reschedule", details);
    const noWire = () => assert.fail("must not dispatch");
    assert.equal((await dispatchSchedulingReceipt(context, request, providerOptions(noWire))).status, "not_configured");
    assert.equal((await service(noWire).submit(context, request)).status, "not_configured");
    assert.equal(await rowFor(context), undefined);
    const voice = voiceFor({}, {});
    const inactive = await voice.confirmSchedulingTurn({ routingContext: context, schedulingTurn: { request } }, "yes");
    assert.equal(inactive.replyType, "scheduling_not_configured");
    const ambiguous = await voice.confirmSchedulingTurn({ routingContext: context, schedulingTurn: { request, uncertain: true } }, "yes");
    assert.equal(ambiguous.replyType, "scheduling_unconfirmed");
    assert.doesNotMatch(ambiguous.replyText, /retry|confirmed the/i);
  });
  await db.query(readFileSync("migrations/draft_aca_rb06_scheduling_execution.sql", "utf8"));

  await t.test("dated reschedule and booking require the exact echoed UTC instant and trusted zone", async () => {
    for (const [index, kind, change] of [
      [2, "reschedule", { instant: "2027-01-12T18:00:00.000Z" }],
      [3, "reschedule", { timeZone: "UTC" }],
      [4, "book", null],
    ]) {
      const context = await contextFor(index);
      const good = fixtureProvider(providerDb, () => kind === "book" ? "booked" : "rescheduled");
      let quote = null;
      if (kind === "book") {
        const quoteRequest = prepareSchedulingRequest(context, "book", details);
        const result = await dispatchSchedulingReceipt(context, quoteRequest, providerOptions(good));
        assert.equal(result.status, "available");
        quote = result.quote;
      }
      const request = prepareSchedulingRequest(context, kind, details, quote);
      assert.deepEqual(request.schedule, { instant: "2027-01-12T19:00:00.000Z", timeZone: "America/Toronto" });
      assert.equal(request.requestHash, wireDigest(request));
      const corrupted = async (...args) => {
        const outcome = await (await good(...args)).json();
        if (change) outcome.schedule = { ...outcome.schedule, ...change };
        else delete outcome.schedule;
        return Response.json(outcome);
      };
      const voice = voiceFor(service(corrupted));
      const reply = await voice.confirmSchedulingTurn({ routingContext: context, schedulingTurn: { request } }, "yes");
      assert.equal(reply.replyType, "scheduling_unconfirmed");
      assert.doesNotMatch(reply.replyText, /confirmed your booking|confirmed the rescheduling/i);
      const pending = await rowFor(context);
      assert.equal(pending.receipt, null);
      assert.deepEqual(JSON.parse(pending.payload).schedule, request.schedule);
      assert.doesNotMatch(pending.payload, /synthetic-private-reference|"details":/);
      const restarted = service(good);
      const result = await restarted.reconcile(7, pending.id);
      assert.equal(result.status, kind === "book" ? "booked" : "rescheduled");
      assert.deepEqual((await rowFor(context)).receipt.schedule, request.schedule);
    }
  });

  await t.test("independent concurrent provider duplicates, rejection and conflicting replay remain fenced after reopening", async () => {
    const request = prepareSchedulingRequest(await contextFor(5), "reschedule", details);
    const provider = fixtureProvider(providerDb);
    const duplicates = await Promise.all([wire(provider, request), wire(provider, request)]);
    for (const duplicate of duplicates) assert.equal((await duplicate.json()).status, "rejected");
    const conflict = prepareSchedulingRequest(await contextFor(5), "reschedule", { ...details, time: "15:00" });
    assert.equal(conflict.idempotencyKey, request.idempotencyKey);
    assert.notEqual(conflict.requestHash, request.requestHash);
    assert.equal((await wire(provider, conflict)).status, 409);
    assert.equal((await wire(provider, { ...request, details: { ...details, time: "16:00" } })).status, 409);
    await providerDb.end();
    providerDb = open();
    const reopened = fixtureProvider(providerDb, () => "rescheduled");
    assert.equal((await (await wire(reopened, request)).json()).status, "rejected");
    assert.equal((await wire(reopened, conflict)).status, 409);
    const lookup = { tenantId: 7, operation: "reconcile", mutationOperation: request.operation,
      requestHash: request.requestHash, idempotencyKey: request.idempotencyKey };
    assert.equal((await (await wire(reopened, lookup)).json()).status, "rejected");
    assert.equal((await wire(reopened, { ...lookup, requestHash: conflict.requestHash })).status, 409);
    const { rows: [count] } = await providerDb.query("SELECT count(*)::int AS count FROM public.rb06_provider_transactions WHERE mutation_key=$1", [request.idempotencyKey]);
    assert.equal(count.count, 1);
  });

  await t.test("interrupted transport and failed receipt persistence cause lookup only and no false spoken success", async () => {
    const context = await contextFor(6);
    const request = prepareSchedulingRequest(context, "reschedule", details);
    const provider = fixtureProvider(providerDb, () => "rescheduled");
    let mutations = 0;
    let lookups = 0;
    const interrupted = new AbortController();
    const adapter = async (...args) => {
      const response = await provider(...args);
      if (JSON.parse(args[1].body).operation === "reconcile") lookups++;
      else { mutations++; interrupted.abort(); }
      return response;
    };
    const session = { routingContext: context, schedulingTurn: { request } };
    let voice = voiceFor(service(adapter, { signal: interrupted.signal }));
    assert.equal((await voice.confirmSchedulingTurn(session, "yes")).replyType, "scheduling_unconfirmed");
    const pinned = await rowFor(context);
    assert.ok(pinned.dispatch_claimed_at);
    assert.equal(pinned.receipt, null);
    voice = voiceFor(service(adapter, { runQuery: (client, sql, args) => {
      if (sql.includes("SET receipt=")) throw Error("synthetic receipt persistence failure");
      return client.query(sql, args);
    } }));
    const failed = await voice.confirmSchedulingTurn(session, "yes");
    assert.equal(failed.replyType, "scheduling_unconfirmed");
    assert.doesNotMatch(failed.replyText, /confirmed the rescheduling/i);
    assert.equal((await rowFor(context)).receipt, null);

    const journal = open();
    try {
      voice = voiceFor(service(adapter, { journal }));
      const results = await Promise.all([voice.confirmSchedulingTurn(session, "yes"), voice.confirmSchedulingTurn(session, "yes")]);
      assert.ok(results.every(reply => reply.replyType === "scheduling_rescheduled"));
    } finally { await journal.end(); }
    assert.equal(mutations, 1);
    assert.equal(lookups, 2);
    const terminal = await rowFor(context);
    assert.deepEqual(terminal.receipt.schedule, request.schedule);
    const changed = { ...terminal, payload: JSON.stringify({ ...JSON.parse(terminal.payload),
      schedule: { ...request.schedule, timeZone: "UTC" } }) };
    assert.equal((await reconcileSchedulingReceipt(7, changed, providerOptions(() => assert.fail("tampered proof must not reach provider")))).status, "unconfirmed");
    await assert.rejects(db.query("UPDATE public.aca_scheduling_transactions SET payload=$2 WHERE id=$1",
      [terminal.id, changed.payload]), /IMMUTABLE_SCHEDULING_REQUEST_PROOF/);
  });

  await t.test("legacy dated receipts without an immutable schedule remain unconfirmed", async () => {
    const context = await contextFor(8);
    const request = prepareSchedulingRequest(context, "reschedule", details);
    const binding = createHash("sha256").update(endpoint).digest("hex");
    const id = "48824830-1a8e-4a2f-95ae-e13e21b2eaca";
    const proof = { receiptContextVersion: 1, id, tenantId: 7, callSid: context.callSid,
      workflowId: schema.cluster_id, workflowVersion: 1, operation: request.operation,
      requestHash: request.requestHash, idempotencyKey: request.idempotencyKey, providerBinding: binding };
    await db.query(`INSERT INTO public.aca_scheduling_transactions
      (id,tenant_id,call_sid,workflow_id,workflow_version,operation,idempotency_key,request_hash,provider_binding,
       payload,receipt,resolved_at,dispatch_claimed_at)
      VALUES ($1,7,$2,$3,1,'reschedule',$4,$5,$6,$7,$8,now(),now())`,
    [id, context.callSid, schema.cluster_id, request.idempotencyKey, request.requestHash, binding, JSON.stringify(proof),
      JSON.stringify({ ...proof, receiptId: "legacy-fixture", status: "rescheduled" })]);
    const recovery = service(() => assert.fail("terminal historical row must not transmit"));
    assert.equal((await recovery.reconcile(7, id)).status, "unconfirmed");
    assert.equal((await recovery.list(7)).find(row => row.id === id).status, "unconfirmed");
  });

  await t.test("a locally recorded terminal rejection cannot be edited or sent again", async () => {
    const context = await contextFor(7);
    const request = prepareSchedulingRequest(context, "reschedule", details);
    const provider = fixtureProvider(providerDb);
    assert.equal((await service(provider).submit(context, request)).status, "rejected");
    const row = await rowFor(context);
    const never = () => assert.fail("terminal outcome must not call the provider");
    assert.equal((await service(never).submit(context, request)).status, "rejected");
    assert.equal((await service(never).reconcile(7, row.id)).status, "rejected");
    await assert.rejects(db.query("UPDATE public.aca_scheduling_transactions SET receipt=receipt || '{\"status\":\"rescheduled\"}' WHERE id=$1",
      [row.id]), /IMMUTABLE_SCHEDULING_TERMINAL_RECEIPT/);
  });
});
