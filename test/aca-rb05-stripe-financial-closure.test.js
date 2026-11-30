"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { randomBytes } = require("node:crypto");
const { isAbsolute } = require("node:path");
const express = require("express");
const Stripe = require("stripe");
const { Pool } = require("pg");
const { verifyAndBindInvoice } = require("../src/brain/verifiedStripeBinding");
const { reconcileOne } = require("../src/brain/stripeReconciliation");
const { reconcileSubscriptionOne } = require("../src/brain/stripeSubscriptionReconciliation");
const { createSubscriptionOverview } = require("../src/brain/subscriptionOverview");

const socket = process.env.ACA_RB05_FIXTURE_SOCKET;
const account = "acct_fixture";
const webhookSecret = "whsec_synthetic_rb05";
const stripe = new Stripe("sk_test_synthetic_rb05");

test("RB05 scoped Stripe financial lifecycle on isolated PostgreSQL", { skip: !socket }, async t => {
  assert.ok(isAbsolute(socket));
  const config = { host: socket, port: 55433, user: "aca_fixture_operator", password: "", ssl: false,
    database: "postgres", statement_timeout: 10000 };
  const database = "rb05_fixture_" + randomBytes(8).toString("hex");
  const control = new Pool(config);
  try { await control.query("CREATE DATABASE " + database); }
  finally { await control.end(); }
  const pool = new Pool({ ...config, database });
  t.after(() => pool.end());
  await pool.query(`CREATE TABLE public.master_tenants(id integer PRIMARY KEY);
    INSERT INTO public.master_tenants VALUES (1),(2);
    CREATE TABLE public.billing_invoices(id integer PRIMARY KEY,tenant_id integer NOT NULL,
      amount_usd numeric NOT NULL,status text NOT NULL,paid_at timestamptz,payment_method text,payment_reference text);
    INSERT INTO public.billing_invoices VALUES (1,1,12,'unpaid'),(2,2,12,'unpaid');`);
  for (const file of ["012_stripe_webhook_idempotency.sql", "013_stripe_event_inbox.sql", "014_stripe_invoice_reconciliation.sql",
    "draft_aca_stripe_customer_identity.sql", "draft_aca_stripe_financial_authority.sql"]) {
    await pool.query(readFileSync("migrations/" + file, "utf8"));
  }
  await pool.query(`INSERT INTO public.aca_stripe_customer_identity VALUES (1,'cus_one',true),(2,'cus_two',true),(1,'cus_test',false);
    INSERT INTO public.aca_stripe_provider_authority VALUES
      (1,'cus_one',true,'acct_fixture','usd'),(2,'cus_two',true,'acct_other','usd'),(1,'cus_test',false,'acct_fixture','usd');
    INSERT INTO public.aca_stripe_subscription_lifecycle
      (subscription_id,tenant_id,stripe_customer_id,livemode,provider_account,currency) VALUES
      ('sub_one',1,'cus_one',true,'acct_fixture','usd'),('sub_two',2,'cus_two',true,'acct_other','usd');`);

  const fake = (invoice = {}, providerAccount = account) => ({
    accounts: { retrieveCurrent: async () => ({ object: "account", id: providerAccount }) },
    invoices: { retrieve: async () => ({ id: "in_one", object: "invoice", livemode: true, currency: "usd",
      status: "open", amount_due: 1200, amount_remaining: 1200, amount_paid: 0, customer: "cus_one", ...invoice }) },
  });
  const input = { invoiceId: 1, tenantId: 1, stripeInvoiceId: "in_one", amountCents: 1200, livemode: true };
  await t.test("verified account and canonical tenant, customer, currency and mode bind exactly once", async () => {
    await assert.rejects(verifyAndBindInvoice(pool, fake({}, "acct_other"), input), /PROVIDER_ACCOUNT_MISMATCH/);
    await assert.rejects(verifyAndBindInvoice(pool, fake(), { ...input, tenantId: 2 }), /PROVIDER_ACCOUNT_MISMATCH/);
    for (const changes of [{ customer: "cus_two" }, { currency: "cad" }, { livemode: false }]) {
      await assert.rejects(verifyAndBindInvoice(pool, fake(changes), input), /PROVIDER_INVOICE_MISMATCH/);
    }
    const attempts = await Promise.allSettled([verifyAndBindInvoice(pool, fake(), input), verifyAndBindInvoice(pool, fake(), input)]);
    assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
    assert.match(attempts.find(x => x.status === "rejected").reason.message, /BINDING_REJECTED/);
  });

  const env = { ACA_STRIPE_WEBHOOK_ENABLED: "true", ACA_STRIPE_PLATFORM_ACCOUNT: account,
    ACA_STRIPE_WEBHOOK_MODE: "live", STRIPE_SECRET_KEY: "sk_test_synthetic_rb05", STRIPE_WEBHOOK_SECRET: webhookSecret };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const poolPath = require.resolve("../src/db/pool");
  require.cache[poolPath] = { exports: pool };
  t.after(() => {
    delete require.cache[poolPath];
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const app = express();
  app.use("/api/stripe", require("../src/routes/stripeWebhook"));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");

  async function send(event) {
    const payload = JSON.stringify(event);
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret });
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/stripe/webhook", {
      method: "POST", headers: { "content-type": "application/json", "stripe-signature": signature }, body: payload,
    });
    return { status: response.status, body: await response.json() };
  }
  function subscription(id, created, status, changes = {}) {
    return { id: "evt_" + id, created, livemode: true, type: "customer.subscription.updated",
      data: { object: { id: "sub_one", object: "subscription", customer: "cus_one", currency: "usd", status, ...changes } } };
  }
  async function observe(tenant) {
    const out = {};
    await createSubscriptionOverview(pool.query.bind(pool))({ tenant_id: tenant }, {
      set() {}, status(code) { out.status = code; return this; }, json(body) { out.body = body; },
    });
    assert.equal(out.status, undefined);
    assert.equal(out.body.authoritativeCurrentState, false);
    assert.equal(out.body.entitlementsGranted, false);
    return out.body.subscriptions;
  }

  await t.test("webhook rejects connected accounts, context and modes and deduplicates simultaneous admission", async () => {
    const event = subscription("latest", 300, "active");
    for (const change of [{ account: "acct_other" }, { context: "acct_other" }, { livemode: false }]) {
      assert.equal((await send({ ...event, ...change })).status, 400);
    }
    const admission = await Promise.all([send(event), send(event)]);
    assert.deepEqual(admission.map(x => x.body.duplicate).sort(), [false, true]);
    assert.equal((await send(subscription("latest", 300, "past_due"))).status, 409);
    assert.equal((await pool.query("SELECT provider_account FROM public.aca_stripe_event_inbox")).rows[0].provider_account, account);
  });

  await t.test("out-of-order concurrent replay keeps latest scoped evidence and denies wrong customer or currency", async () => {
    await send(subscription("earlier", 200, "trialing"));
    const concurrent = await Promise.all([reconcileSubscriptionOne(pool), reconcileSubscriptionOne(pool)]);
    assert.deepEqual(concurrent.sort(), ["observed", "stale"]);
    for (const changes of [{ customer: "cus_two" }, { currency: "cad" }, { id: "sub_two", customer: "cus_two" }]) {
      await send(subscription("mismatch" + randomBytes(3).toString("hex"), 350, "active", changes));
      assert.equal(await reconcileSubscriptionOne(pool), "unmatched");
    }
    assert.deepEqual(await observe(1), [{ observedStatus: "active", observedAt: "300" }]);
    assert.deepEqual(await observe(2), [{ observedStatus: "unknown", observedAt: null }]);
    assert.equal(await reconcileSubscriptionOne(pool), false);
  });

  await t.test("cancellation and late stale events remain terminal, while resurrection is quarantined", async () => {
    const deletion = { ...subscription("cancel", 400, "canceled"), type: "customer.subscription.deleted" };
    await send(deletion);
    assert.equal(await reconcileSubscriptionOne(pool), "observed");
    await send(subscription("stale", 399, "past_due"));
    assert.equal(await reconcileSubscriptionOne(pool), "stale");
    assert.deepEqual(await observe(1), [{ observedStatus: "canceled", observedAt: "400" }]);
    await send(subscription("resurrect", 500, "active"));
    assert.equal(await reconcileSubscriptionOne(pool), "quarantined");
    assert.deepEqual(await observe(1), [{ observedStatus: "unknown", observedAt: null }]);
  });

  await t.test("same-second conflicting states quarantine and a worker failure leaves durable data retryable", async () => {
    await pool.query(`INSERT INTO public.aca_stripe_subscription_lifecycle
      (subscription_id,tenant_id,stripe_customer_id,livemode,provider_account,currency)
      VALUES ('sub_conflict',1,'cus_one',true,'acct_fixture','usd');`);
    await send(subscription("tieA", 600, "active", { id: "sub_conflict" }));
    assert.equal(await reconcileSubscriptionOne(pool), "observed");
    await send(subscription("tieB", 600, "past_due", { id: "sub_conflict" }));
    await pool.query(`CREATE FUNCTION public.rb05_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic reconciliation failure'; END $$;
      CREATE TRIGGER rb05_failure BEFORE UPDATE ON public.aca_stripe_event_inbox
      FOR EACH ROW EXECUTE FUNCTION public.rb05_failure();`);
    await assert.rejects(reconcileSubscriptionOne(pool), /STRIPE_SUBSCRIPTION_RECONCILIATION_FAILED/);
    const pending = await pool.query("SELECT count(*)::int AS count FROM public.aca_stripe_event_inbox WHERE reconciled_at IS NULL");
    assert.equal(pending.rows[0].count, 1);
    assert.deepEqual((await observe(1))[0], { observedStatus: "active", observedAt: "600" });
    await pool.query("DROP TRIGGER rb05_failure ON public.aca_stripe_event_inbox");
    assert.equal(await reconcileSubscriptionOne(pool), "quarantined");
    assert.deepEqual((await observe(1))[0], { observedStatus: "unknown", observedAt: null });
  });

  await t.test("invoice settlement requires account provenance and rollback leaves no partial settlement", async () => {
    const invoice = { object: "invoice", id: "in_one", customer: "cus_one", currency: "usd", status: "paid",
      paid: true, paid_out_of_band: false, amount_paid: 1200, amount_due: 1200, amount_remaining: 0 };
    const payload = { id: "evt_invoice", type: "invoice.payment_succeeded", livemode: true, data: { object: invoice } };
    process.env.ACA_STRIPE_PLATFORM_ACCOUNT = "acct_other";
    try { await send(payload); } finally { process.env.ACA_STRIPE_PLATFORM_ACCOUNT = account; }
    assert.equal(await reconcileOne(pool), "unmatched");
    await send({ ...payload, id: "evt_right" });
    await pool.query(`CREATE TRIGGER rb05_failure BEFORE INSERT ON public.aca_billing_notification_outbox
      FOR EACH ROW EXECUTE FUNCTION public.rb05_failure();`);
    await assert.rejects(reconcileOne(pool), /STRIPE_RECONCILIATION_FAILED/);
    assert.equal((await pool.query("SELECT status FROM public.billing_invoices WHERE id=1")).rows[0].status, "unpaid");
    await pool.query("DROP TRIGGER rb05_failure ON public.aca_billing_notification_outbox");
    const settled = await Promise.all([reconcileOne(pool), reconcileOne(pool)]);
    assert.equal(settled.filter(x => x === "settled").length, 1);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM public.aca_billing_notification_outbox")).rows[0].count, 1);
  });
});
