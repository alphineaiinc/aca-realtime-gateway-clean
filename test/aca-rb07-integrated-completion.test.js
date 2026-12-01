"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { isAbsolute } = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const { Pool } = require("pg");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { saveConfirmedRequest } = require("../src/voice/confirmedRequestStore");
const { createSchedulingRecovery } = require("../src/voice/schedulingRecovery");
const { prepareSchedulingRequest, serializeRecoveryContext, describeSchedulingEndpoint } = require("../src/voice/schedulingProvider");
const { confirmSchedulingTurn } = require("../src/voice/schedulingTurn");
const { createSubscriptionOverview } = require("../src/brain/subscriptionOverview");

function isolated(file, mocks, runtimeEnv = {}) {
  const filename = require.resolve(file);
  const local = createRequire(filename);
  const mod = { exports: {} };
  compileFunction(readFileSync(filename, "utf8"), ["require", "module", "process"], { filename })(
    name => Object.hasOwn(mocks, name) ? mocks[name] : local(name), mod, { env: runtimeEnv });
  return mod.exports;
}

const socket = process.env.ACA_RB07_FIXTURE_SOCKET;
const env = { ACA_SCHEDULING_PROVIDER_ENDPOINTS: '{"7":"https://seven.example.test/schedule"}' };
const schema = {
  cluster_id: "rb07_fixture", version: 1, scheduling: { timeZone: "America/Toronto" },
  slot_definitions: { note: { type: "string" }, date: { type: "date" }, time: { type: "time" } },
  intents: [
    { intent: "handoff", scheduling: { operation: "handoff" }, required_slots: ["note"] },
    { intent: "cancel", scheduling: { operation: "cancel", reference_slot: "note" }, required_slots: ["note"] },
    { intent: "reschedule", scheduling: { operation: "reschedule", reference_slot: "note" }, required_slots: ["note", "date", "time"] },
  ].map(intent => ({ ...intent, optional_slots: [], confirmation_slots: intent.required_slots })),
  intake_profile: { required: ["note"], optional: [], slotQuestions: { note: "Which reference?", date: "Which date?", time: "Which time?" } },
};
const intake = { ...schema, cluster_id: "rb07_intake",
  intents: [{ intent: "capture_request", required_slots: ["note"], optional_slots: [], confirmation_slots: ["note"] }] };
const intakeContextFor = i => createTenantResolver({ query: async sql => ({ rows: sql.includes("tenant_phone_numbers")
  ? [{ tenant_id: 7, is_active: true }]
  : [{ workflow_id: intake.cluster_id, workflow_version: 1, is_active: true, definition_active: true, schema_json: intake }] }) })({
  calledNumber: "+14165550107", callSid: "CA" + String(i).padStart(32, "0"),
});
const details = { note: "Synthetic callback request." };
const dated = { ...details, date: "2027-01-12", time: "14:00" };
const resolve = createTenantResolver({ query: async sql => ({ rows: sql.includes("tenant_phone_numbers")
  ? [{ tenant_id: 7, is_active: true }]
  : [{ workflow_id: schema.cluster_id, workflow_version: 1, is_active: true, definition_active: true, schema_json: schema }] }) });
const contextFor = i => resolve({ calledNumber: "+14165550107", callSid: "CA" + String(i).padStart(32, "0") });

test("RB07 integrated request admission and verification-only review", { skip: !socket }, async t => {
  assert.ok(isAbsolute(socket));
  const config = { host: socket, port: 55433, user: "aca_fixture_operator", password: "", ssl: false,
    database: "postgres", statement_timeout: 10000 };
  const database = "rb07_fixture_" + randomBytes(8).toString("hex");
  const control = new Pool(config);
  try { await control.query("CREATE DATABASE " + database); }
  finally { await control.end(); }
  const pool = new Pool({ ...config, database });
  const previousFlag = process.env.ACA_SCHEDULING_RECOVERY_ENABLED;
  delete process.env.ACA_SCHEDULING_RECOVERY_ENABLED;
  const poolPath = require.resolve("../src/db/pool");
  require.cache[poolPath] = { exports: pool };
  t.after(async () => {
    delete require.cache[poolPath];
    if (previousFlag === undefined) delete process.env.ACA_SCHEDULING_RECOVERY_ENABLED;
    else process.env.ACA_SCHEDULING_RECOVERY_ENABLED = previousFlag;
    await pool.end();
  });
  const migration = file => pool.query(readFileSync("migrations/" + file, "utf8"));
  await pool.query("CREATE TABLE public.master_tenants (id integer PRIMARY KEY); INSERT INTO public.master_tenants VALUES (7)");
  await migration("007_secure_voice_routing.sql");
  await migration("009_customer_requests.sql");
  await pool.query("INSERT INTO public.voice_workflow_definitions VALUES ($1,1,$2,true)", [schema.cluster_id, JSON.stringify(schema)]);

  await pool.query("INSERT INTO public.voice_workflow_definitions VALUES ($1,1,$2,true)", [intake.cluster_id, JSON.stringify(intake)]);

  let wireCalls = 0;
  function transaction({ intercept, afterCommit } = {}) {
    return async work => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await work((sql, values) => intercept ? intercept(client, sql, values) : client.query(sql, values));
        await client.query("COMMIT");
        if (afterCommit) afterCommit();
        return result;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally { client.release(); }
    };
  }
  function recovery(options) {
    return createSchedulingRecovery({
      query: pool.query.bind(pool),
      providerOptions: { env, fetchImpl: () => { wireCalls++; throw Error("unexpected provider call"); } },
      transact: transaction(options),
    });
  }
  const byCall = context => pool.query(`SELECT r.intent,r.details,o.delivered_at,r.id
    FROM public.aca_customer_requests r JOIN public.aca_request_outbox o ON o.request_id=r.id AND o.tenant_id=r.tenant_id
    WHERE r.tenant_id=$1 AND r.call_sid=$2`, [context.tenantId, context.callSid]);
  const journal = id => pool.query("SELECT receipt,review_request_id FROM public.aca_scheduling_transactions WHERE id=$1", [id]);
  async function seed(context, { operation = "cancel", version = 2, status, adjust = value => value, claimed = true, connection = pool } = {}) {
    const id = randomUUID();
    const request = prepareSchedulingRequest(context, operation, operation === "cancel" ? details : dated);
    const binding = describeSchedulingEndpoint(context.tenantId, env);
    const proof = JSON.parse(serializeRecoveryContext(id, request, binding, { managed: false }));
    if (version === 1) {
      proof.receiptContextVersion = 1;
      delete proof.schedule;
      delete proof.detailsHash;
    }
    const receipt = status ? adjust({
      tenantId: context.tenantId, operation, idempotencyKey: request.idempotencyKey,
      requestHash: request.requestHash, receiptId: "rb07-fixture", status,
    }) : null;
    await connection.query(`INSERT INTO public.aca_scheduling_transactions
      (id,tenant_id,call_sid,workflow_id,workflow_version,operation,idempotency_key,request_hash,provider_binding,
       payload,receipt,resolved_at,dispatch_claimed_at)
      VALUES ($1,$2,$3,$4,1,$5,$6,$7,$8,$9,$10,CASE WHEN $10::jsonb IS NULL THEN NULL ELSE now() END,
       CASE WHEN $11 THEN now() END)`,
    [id, context.tenantId, context.callSid, schema.cluster_id, operation, request.idempotencyKey, request.requestHash,
      binding, JSON.stringify(proof), receipt === null ? null : JSON.stringify(receipt), claimed]);
    return { id, request, receipt };
  }

  await t.test("non-scheduling-only schema admits legitimate intake and leaves notification pending", async () => {
    const context = await intakeContextFor(1);
    await saveConfirmedRequest(context, "capture_request", details);
    assert.equal((await byCall(context)).rows[0].delivered_at, null);
  });

  for (const file of ["draft_aca_scheduling_recovery.sql", "draft_aca_pilot_readiness.sql", "draft_aca_pilot_dispatch_fence.sql",
    "draft_aca_integrated_dispatch_acceptance.sql", "draft_aca_rb06_scheduling_execution.sql"]) await migration(file);

  await t.test("RB07-A disabling scheduling execution retains the historical boundary", async () => {
    const context = await contextFor(2);
    process.env.ACA_SCHEDULING_RECOVERY_ENABLED = "true";
    try { await seed(context); } finally { delete process.env.ACA_SCHEDULING_RECOVERY_ENABLED; }
    await assert.rejects(saveConfirmedRequest(context, "handoff", details), /SCHEDULING_REVIEW_REQUIRED/);
    assert.equal((await byCall(context)).rowCount, 0);
  });

  await t.test("RB07-B raw rejection with invalid proof cannot admit a conflicting request", async () => {
    const context = await contextFor(3);
    await seed(context, { status: "rejected", adjust: receipt => ({ ...receipt, requestHash: "0".repeat(64) }) });
    await assert.rejects(recovery().saveRequest(context, "handoff", details), /SCHEDULING_REVIEW_REQUIRED/);
    assert.equal((await byCall(context)).rowCount, 0);
  });

  await t.test("RB07-C unverified historical terminal evidence can queue one verification-only review", async () => {
    const context = await contextFor(4);
    const { id, receipt } = await seed(context, { operation: "reschedule", version: 1, status: "rescheduled" });
    const store = recovery();
    assert.deepEqual(await Promise.all([store.escalate(7, id), store.escalate(7, id)]),
      [{ status: "review_requested" }, { status: "review_requested" }]);
    const saved = (await byCall(context)).rows;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].intent, "scheduling_recovery_review");
    assert.equal(saved[0].details.transaction_id, id);
    assert.match(saved[0].details.instruction, /Verify outcome only/);
    assert.equal(saved[0].delivered_at, null);
    assert.deepEqual((await journal(id)).rows[0].receipt, receipt);
    assert.equal((await store.submit(context, prepareSchedulingRequest(context, "cancel", details))).status, "unconfirmed");
    assert.equal(wireCalls, 0);
  });

  await t.test("ambiguous journal availability fails closed while verified non-scheduling intake remains available", async () => {
    const context = await intakeContextFor(5);
    await pool.query("ALTER TABLE public.aca_scheduling_transactions RENAME TO rb07_hidden_journal");
    try {
      await assert.rejects(saveConfirmedRequest(context, "capture_request", details), /SCHEDULING_STORAGE_UNAVAILABLE/);
      assert.equal((await byCall(context)).rowCount, 0);
    } finally {
      await pool.query("ALTER TABLE public.rb07_hidden_journal RENAME TO aca_scheduling_transactions");
    }
    await assert.rejects(saveConfirmedRequest(context, "capture_request", details, {
      transact: transaction({ intercept: (client, sql, args) => {
        if (sql.includes("AS journal_present")) throw Error("synthetic catalog failure");
        return client.query(sql, args);
      } }),
    }), /synthetic catalog failure/);
    assert.equal((await byCall(context)).rowCount, 0);
    await saveConfirmedRequest(context, "capture_request", details);
    assert.equal((await byCall(context)).rowCount, 1);
  });

  await t.test("request admission serializes with historical scheduling admission and concurrent identical saves share one record", async () => {
    const context = await contextFor(6);
    const blocker = await pool.connect();
    let pending;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        ["aca-scheduling:7:" + context.callSid]);
      pending = assert.rejects(saveConfirmedRequest(context, "handoff", details), /SCHEDULING_REVIEW_REQUIRED/);
      pending.catch(() => {});
      let observed = false;
      for (let i = 0; i < 60 && !observed; i++) {
        const { rows: [row] } = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE $1::integer = ANY(pg_blocking_pids(pid))) AS waiting`, [blocker.processID]);
        observed = row.waiting;
        if (!observed) await pause(20);
      }
      assert.ok(observed, "intake waits for the same PostgreSQL call lock");
      await seed(context, { connection: blocker });
      await blocker.query("COMMIT");
      await pending;
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      if (pending) await pending.catch(() => {});
    }
    assert.equal((await byCall(context)).rowCount, 0);
    const normal = await intakeContextFor(7);
    const ids = await Promise.all([saveConfirmedRequest(normal, "capture_request", details),
      saveConfirmedRequest(normal, "capture_request", details)]);
    assert.equal(ids[0], ids[1]);
    assert.equal((await byCall(normal)).rowCount, 1);
  });

  await t.test("malformed, legacy and unclaimed rejections block conflicting intake, while a current verified rejection permits it", async () => {
    const variants = [{ adjust: () => ({}) }, { version: 1 }, { claimed: false }, {}];
    for (const [index, variant] of variants.entries()) {
      const context = await contextFor(8 + index);
      await seed(context, { status: "rejected", ...variant });
      if (index === 3) {
        await saveConfirmedRequest(context, "handoff", details);
        assert.equal((await byCall(context)).rowCount, 1);
      } else {
        await assert.rejects(saveConfirmedRequest(context, "handoff", details), /SCHEDULING_REVIEW_REQUIRED/);
        assert.equal((await byCall(context)).rowCount, 0);
      }
    }
  });

  await t.test("review linkage, request and outbox roll back together and a lost acknowledgement cannot duplicate review", async () => {
    const context = await contextFor(12);
    const { id, receipt } = await seed(context, { operation: "reschedule", version: 1, status: "rescheduled" });
    const failing = recovery({ intercept: async (client, sql, values) => {
      const result = await client.query(sql, values);
      if (sql.includes("SET review_request_id")) throw Error("synthetic rollback after linkage");
      return result;
    } });
    await assert.rejects(failing.escalate(7, id), /synthetic rollback after linkage/);
    assert.equal((await byCall(context)).rowCount, 0);
    assert.deepEqual((await journal(id)).rows[0], { receipt, review_request_id: null });

    const lostAck = recovery({ afterCommit: () => { throw Error("synthetic lost review acknowledgement"); } });
    await assert.rejects(lostAck.escalate(7, id), /synthetic lost review acknowledgement/);
    assert.deepEqual(await recovery().escalate(7, id), { status: "review_requested" });
    const rows = (await byCall(context)).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].delivered_at, null);
    assert.deepEqual((await journal(id)).rows[0], { receipt, review_request_id: rows[0].id });
    assert.equal(wireCalls, 0);
  });

  await t.test("spoken intake acknowledges only durable request recording after a lost commit acknowledgement", async () => {
    const context = await intakeContextFor(13);
    let transmit = transaction({ afterCommit: () => { throw Error("synthetic lost intake acknowledgement"); } });
    const controller = isolated("../src/voice/sessionController", {
      "./workflowExtractor": { extractWorkflowTurn: () => assert.fail("confirmation must use the pinned snapshot") },
      "./workflowReplyComposer": { composeReply: () => assert.fail("confirmation wording is deterministic") },
      "./confirmedRequestStore": {
        saveConfirmedRequest: (ctx, intent, slots) => saveConfirmedRequest(ctx, intent, slots, { transact: transmit }),
      },
    });
    const { getSession } = require("../src/voice/voiceSessionStore");
    controller.handleCallStarted(context.callSid, { routingContext: context });
    try {
      Object.assign(getSession(context.callSid), { active_intent: "capture_request", workflowStatus: "ready_for_confirmation",
        confirmationBlocked: false, intakeConfirmation: { intent: "capture_request", slots: details } });
      const yes = () => controller.handleCallerTurn({ callSid: context.callSid, transcript: "yes" });
      const uncertain = await yes();
      assert.equal(uncertain.replyType, "request_save_failed");
      assert.match(uncertain.replyText, /could not verify/);
      assert.equal((await byCall(context)).rowCount, 1);
      transmit = transaction();
      const recorded = await yes();
      assert.equal(recorded.replyType, "details_confirmed");
      assert.match(recorded.replyText, /request has been recorded/);
      assert.match(recorded.replyText, /fulfillment are not yet confirmed/);
      assert.doesNotMatch(recorded.replyText, /delivered|payment|confirmed your booking/i);
      assert.equal((await byCall(context)).rowCount, 1);
      assert.equal((await byCall(context)).rows[0].delivered_at, null);
    } finally { controller.handleCallEnded(context.callSid); }
    const pending = await contextFor(14);
    await seed(pending);
    const handoff = { routingContext: pending, schedulingTurn: { request: prepareSchedulingRequest(pending, "handoff", details) } };
    const denied = await confirmSchedulingTurn(handoff, "yes");
    assert.equal(denied.replyType, "scheduling_handoff_unconfirmed");
    assert.doesNotMatch(denied.replyText, /request was recorded|booking was confirmed/i);
  });

  await t.test("notification ambiguity stays pending and observed subscription state confers no payment settlement or entitlement", async () => {
    await migration("010_notification_recipients.sql");
    await migration("018_request_email_reservations.sql");
    await pool.query("INSERT INTO public.aca_notification_recipients VALUES (7,'fixture@example.test',now(),true)");
    const worker = isolated("../src/voice/requestNotificationWorker", {}, {
      ACA_PRODUCTION_EMAIL_ENABLED: "true", RENDER_SERVICE_ID: "srv-d3rfh8umcj7s73cj28c0",
      ACA_PRODUCTION_EMAIL_DATABASE: database,
    });
    let sends = 0;
    await assert.rejects(worker.deliverOne({ pool, sendMail: async () => {
      sends++;
      throw Error("synthetic unknown provider acknowledgement");
    } }), /REQUEST_NOTIFICATION_UNCERTAIN/);
    const { rows: [reservation] } = await pool.query(`SELECT s.state,o.delivered_at FROM public.aca_request_email_reservations s
      JOIN public.aca_request_outbox o USING (request_id,tenant_id)`);
    assert.deepEqual(reservation, { state: "uncertain", delivered_at: null });
    assert.equal(sends, 1);

    await pool.query(`CREATE TABLE public.billing_invoices(id integer PRIMARY KEY, tenant_id integer, status text);
      INSERT INTO public.billing_invoices VALUES (1,7,'unpaid');`);
    for (const file of ["012_stripe_webhook_idempotency.sql", "013_stripe_event_inbox.sql", "014_stripe_invoice_reconciliation.sql",
      "draft_aca_stripe_customer_identity.sql", "draft_aca_stripe_financial_authority.sql"]) await migration(file);
    await pool.query(`INSERT INTO public.aca_stripe_customer_identity VALUES (7,'cus_fixture',true);
      INSERT INTO public.aca_stripe_provider_authority VALUES (7,'cus_fixture',true,'acct_fixture','usd');
      INSERT INTO public.aca_stripe_subscription_lifecycle VALUES
        ('sub_fixture',7,'cus_fixture',true,'acct_fixture','usd','active',100);`);
    let observed;
    await createSubscriptionOverview(pool.query.bind(pool))({ tenant_id: 7 }, {
      set() {}, status(code) { assert.fail("unexpected status " + code); }, json(body) { observed = body; },
    });
    assert.deepEqual(observed, { ok: true, coverage: "provider_event_observations_only",
      subscriptions: [{ observedStatus: "active", observedAt: "100" }], authoritativeCurrentState: false, entitlementsGranted: false });
    assert.equal((await pool.query("SELECT status FROM public.billing_invoices")).rows[0].status, "unpaid");
    assert.equal((await pool.query("SELECT * FROM public.aca_billing_notification_outbox")).rowCount, 0);
  });

});
