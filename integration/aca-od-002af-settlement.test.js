"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { Client } = require("pg");
const { reconcileOne } = require("../src/brain/stripeReconciliation");
const { invoiceCompatibility } = require("../tools/aca-qualification-offline/rb08-policy/review.cjs");
const { reconcileSubscriptionOne } = require("../src/brain/stripeSubscriptionReconciliation");

const host = "/tmp/aca-od-002af-pg";
const migration = name => readFileSync(resolve(__dirname, "../migrations", name), "utf8");
const authority = migration("draft_aca_stripe_financial_authority.sql");
const privilegeDenied = error => error.code === "42501";

test("ACA-OD-002AF native settlement authority and restricted worker", async t => {
  const config = { host, database: "aca_od_002af_fixture", user: "fixture_owner",
    port: 5432, password: "", ssl: false, statement_timeout: 5000 };
  const owner = new Client(config);
  await owner.connect();
  t.after(() => owner.end());
  const { rows: [identity] } = await owner.query(
    "SELECT current_database() AS db, current_user AS role, inet_server_addr() AS addr");
  assert.deepEqual(identity, { db: config.database, role: config.user, addr: null });

  await owner.query(`
    CREATE ROLE aca_financial_settlement NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    CREATE TABLE public.master_tenants(id integer PRIMARY KEY);
    INSERT INTO public.master_tenants VALUES (1),(2);
    CREATE TABLE public.billing_invoices (
      id integer PRIMARY KEY, tenant_id integer NOT NULL REFERENCES public.master_tenants,
      amount_usd numeric NOT NULL, status text NOT NULL, paid_at timestamptz,
      payment_method text, payment_reference text
    );
    INSERT INTO public.billing_invoices(id,tenant_id,amount_usd,status)
      VALUES (1,1,12,'unpaid'),(2,2,12,'unpaid'),(3,1,12,'unpaid');
  `);
  for (const file of ["012_stripe_webhook_idempotency.sql", "013_stripe_event_inbox.sql",
    "014_stripe_invoice_reconciliation.sql", "draft_aca_stripe_customer_identity.sql"]) {
    await owner.query(migration(file));
  }

  const schema = async () => (await owner.query(`
    SELECT (
      SELECT count(*)::int FROM information_schema.columns WHERE table_schema='public'
        AND ((table_name='aca_stripe_event_inbox' AND column_name='provider_account')
          OR (table_name='aca_stripe_invoice_bindings' AND column_name IN ('provider_account','currency')))
    ) AS columns, (
      SELECT count(*)::int FROM information_schema.tables WHERE table_schema='public'
        AND table_name IN ('aca_stripe_provider_authority','aca_stripe_subscription_lifecycle')
    ) AS tables
  `)).rows[0];

  await t.test("existing authority migration rolls back its DDL on late failure and adds exactly the missing schema", async () => {
    assert.deepEqual(await schema(), { columns: 0, tables: 0 });
    await owner.query("CREATE INDEX aca_stripe_subscription_history_idx ON public.aca_stripe_event_inbox(event_id)");
    await assert.rejects(owner.query(authority), { code: "42P07" });
    await owner.query("ROLLBACK");
    assert.deepEqual(await schema(), { columns: 0, tables: 0 });
    await owner.query("DROP INDEX public.aca_stripe_subscription_history_idx");
    await owner.query(authority);
    assert.deepEqual(await schema(), { columns: 3, tables: 2 });
  });

  await owner.query(migration("draft_aca_stripe_settlement_role.sql"));
  await owner.query(`
    INSERT INTO public.aca_stripe_customer_identity VALUES (1,'cus_one',true),(2,'cus_two',true);
    INSERT INTO public.aca_stripe_provider_authority VALUES
      (1,'cus_one',true,'acct_one','usd'),(2,'cus_two',true,'acct_two','usd');
    INSERT INTO public.aca_stripe_invoice_bindings VALUES
      ('in_one','cus_one',1,1,1200,true,'acct_one','usd'),
      ('in_two','cus_two',2,2,1200,true,'acct_two','usd'),
      ('in_three','cus_one',3,1,1200,true,'acct_one','usd');
    INSERT INTO public.aca_stripe_subscription_lifecycle
      (subscription_id,tenant_id,stripe_customer_id,livemode,provider_account,currency) VALUES
      ('sub_shared',1,'cus_one',true,'acct_one','usd'),
      ('sub_shared',2,'cus_two',true,'acct_two','usd');
  `);
  const sqlstates = [];
  async function asSettlement(work) {
    const client = new Client(config);
    await client.connect();
    try {
      await client.query("SET SESSION AUTHORIZATION aca_financial_settlement");
      const { rows: [role] } = await client.query("SELECT session_user,current_user");
      assert.deepEqual(Object.values(role), ["aca_financial_settlement", "aca_financial_settlement"]);
      return await work(client);
    } finally { await client.end(); }
  }
  const run = worker => asSettlement(client => worker({
    connect: async () => ({
      async query(...args) {
        try { return await client.query(...args); }
        catch (error) { sqlstates.push(error.code); throw error; }
      },
      release() {},
    }),
  }));

  async function enqueue(id, type, account, object) {
    const payload = { id, type, livemode: true, created: 200, data: { object } };
    await owner.query("INSERT INTO public.aca_stripe_webhook_events(event_id,event_type,status) VALUES ($1,$2,'processing')", [id, type]);
    await owner.query("INSERT INTO public.aca_stripe_event_inbox(event_id,payload,provider_account) VALUES ($1,$2,$3)",
      [id, payload, account]);
  }
  const invoice = (id, customer) => ({ id, customer, object: "invoice", status: "paid", currency: "usd",
    paid: true, paid_out_of_band: false, amount_due: 1200, amount_paid: 1200, amount_remaining: 0 });
  const invoiceState = id => owner.query("SELECT status FROM public.billing_invoices WHERE id=$1", [id])
    .then(({ rows }) => rows[0].status);
  const outcome = id => owner.query(
    "SELECT reconciliation_outcome FROM public.aca_stripe_event_inbox WHERE event_id=$1", [id])
    .then(({ rows }) => rows[0].reconciliation_outcome);
  const notifications = () => owner.query(
    "SELECT event_id,invoice_id,tenant_id FROM public.aca_billing_notification_outbox ORDER BY event_id")
    .then(({ rows }) => rows);

  await t.test("settlement role cannot mutate authority, provenance, invoice ownership or unrelated columns", async () => {
    await asSettlement(async client => {
      for (const statement of [
        "UPDATE public.aca_stripe_provider_authority SET currency='cad'",
        "UPDATE public.aca_stripe_invoice_bindings SET provider_account='acct_two'",
        "UPDATE public.aca_stripe_event_inbox SET payload='{}'",
        "UPDATE public.billing_invoices SET tenant_id=2",
        "UPDATE public.billing_invoices SET amount_usd=0",
        "UPDATE public.aca_stripe_subscription_lifecycle SET tenant_id=2",
        "UPDATE public.aca_billing_notification_outbox SET delivered_at=now()",
        "SELECT tenant_id FROM public.aca_billing_notification_outbox",
        "SELECT * FROM public.aca_stripe_provider_authority",
        "DELETE FROM public.billing_invoices",
        "CREATE TABLE public.forbidden(id integer)",
        "SET ROLE fixture_owner",
      ]) await assert.rejects(client.query(statement), privilegeDenied);
    });
  });

  await t.test("native column ACLs match the corrected 27-check invoice contract", async () => {
    const { rows } = await owner.query(`
      SELECT table_name, column_name, ARRAY(
        SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) AS privilege
        WHERE has_column_privilege('aca_financial_settlement',
          format('%I.%I', table_schema, table_name), column_name, privilege)
      ) AS privileges
      FROM information_schema.columns WHERE table_schema='public' AND table_name IN
        ('aca_stripe_event_inbox','aca_stripe_invoice_bindings','billing_invoices','aca_billing_notification_outbox')
    `);
    const report = invoiceCompatibility(rows.map(({ table_name, column_name, privileges }) =>
      ["column", "aca_financial_settlement", "public", table_name, column_name, privileges]));
    assert.deepEqual(report, { required: 27, missing: [], denied: [], status: "MATCH" });
  });

  await t.test("legitimate restricted invoice settlement creates exactly one tenant notification", async () => {
    await enqueue("evt_legitimate", "invoice.payment_succeeded", "acct_one", invoice("in_one", "cus_one"));
    await owner.query("REVOKE SELECT (event_id) ON public.aca_billing_notification_outbox FROM aca_financial_settlement");
    try {
      await assert.rejects(run(reconcileOne), /STRIPE_RECONCILIATION_FAILED/);
      assert.equal(sqlstates.at(-1), "42501");
      assert.equal(await invoiceState(1), "unpaid");
      assert.equal(await outcome("evt_legitimate"), null);
      assert.deepEqual(await notifications(), []);
    } finally {
      await owner.query("GRANT SELECT (event_id) ON public.aca_billing_notification_outbox TO aca_financial_settlement");
    }
    assert.equal(await run(reconcileOne), "settled");
    assert.equal(await invoiceState(1), "paid");
    assert.equal(await invoiceState(2), "unpaid");
    assert.deepEqual(await notifications(), [{ event_id: "evt_legitimate", invoice_id: 1, tenant_id: 1 }]);
    assert.equal(await run(reconcileOne), false);
  });

  await t.test("mixed-tenant account and customer evidence cannot settle or forge an authority tuple", async () => {
    await enqueue("evt_cross", "invoice.payment_succeeded", "acct_one", invoice("in_two", "cus_two"));
    assert.equal(await run(reconcileOne), "unmatched");
    assert.equal(await invoiceState(2), "unpaid");
    assert.equal((await notifications()).length, 1);
    await assert.rejects(owner.query(`
      UPDATE public.aca_stripe_invoice_bindings SET provider_account='acct_one' WHERE invoice_id=2
    `), { code: "23503" });
  });

  await t.test("restricted subscription projection scopes identical subscription IDs by account and customer", async () => {
    const object = { id: "sub_shared", customer: "cus_one", object: "subscription", currency: "usd", status: "active" };
    await enqueue("evt_sub_cross", "customer.subscription.updated", "acct_two", object);
    assert.equal(await run(reconcileSubscriptionOne), "unmatched");
    await enqueue("evt_sub_right", "customer.subscription.updated", "acct_one", object);
    assert.equal(await run(reconcileSubscriptionOne), "observed");
    const { rows } = await owner.query(
      "SELECT tenant_id,observed_status FROM public.aca_stripe_subscription_lifecycle ORDER BY tenant_id");
    assert.deepEqual(rows, [{ tenant_id: 1, observed_status: "active" }, { tenant_id: 2, observed_status: "unknown" }]);
  });

  await t.test("late inbox failure rolls back invoice and outbox and permits retry", async () => {
    await enqueue("evt_retry", "invoice.payment_succeeded", "acct_one", invoice("in_three", "cus_one"));
    await owner.query(`
      CREATE FUNCTION public.fixture_abort() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'fixture rollback'; END $$;
      CREATE TRIGGER fixture_abort BEFORE UPDATE ON public.aca_stripe_event_inbox
        FOR EACH ROW WHEN (OLD.event_id = 'evt_retry') EXECUTE FUNCTION public.fixture_abort();
    `);
    await assert.rejects(run(reconcileOne), /STRIPE_RECONCILIATION_FAILED/);
    assert.equal(sqlstates.at(-1), "P0001");
    assert.equal(await invoiceState(3), "unpaid");
    assert.equal(await outcome("evt_retry"), null);
    assert.equal((await notifications()).length, 1);
    await owner.query("DROP TRIGGER fixture_abort ON public.aca_stripe_event_inbox");
    assert.equal(await run(reconcileOne), "settled");
    assert.equal(await invoiceState(3), "paid");
    assert.equal(await outcome("evt_retry"), "settled");
    assert.equal((await notifications()).length, 2);
  });
});
