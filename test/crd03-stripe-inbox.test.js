"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const express = require("express");
const Stripe = require("stripe");
const { PGlite } = require("@electric-sql/pglite");

test("signed inbox distinguishes exact replay from conflicting payloads", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("CREATE TABLE aca_stripe_webhook_events(event_id text PRIMARY KEY, event_type text, status text, processed_at timestamptz)");
  await db.exec(readFileSync("migrations/013_stripe_event_inbox.sql", "utf8"));
  await db.exec("ALTER TABLE aca_stripe_event_inbox ADD COLUMN provider_account text");
  const poolPath = require.resolve("../src/db/pool");
  require.cache[poolPath] = { exports: db };
  const env = {
    ACA_STRIPE_WEBHOOK_ENABLED: "true",
    ACA_STRIPE_PLATFORM_ACCOUNT: "acct_fixture",
    ACA_STRIPE_WEBHOOK_MODE: "test",
    STRIPE_SECRET_KEY: "sk_test_synthetic_fixture",
    STRIPE_WEBHOOK_SECRET: "whsec_synthetic_fixture",
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    delete require.cache[poolPath];
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const route = require.resolve("../src/routes/stripeWebhook");
  const app = express();
  app.use("/api/stripe", require(route));
  delete require.cache[route];
  app.use("/after-reload", require(route));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");

  const stripe = new Stripe(env.STRIPE_SECRET_KEY);
  async function send(status, { path = "api/stripe", secret = env.STRIPE_WEBHOOK_SECRET } = {}) {
    const payload = JSON.stringify({
      id: "evt_fixture", type: "customer.subscription.updated", created: 100, livemode: false,
      data: { object: { id: "sub_fixture", object: "subscription", status, customer: "cus_fixture" } },
    });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/" + path + "/webhook", {
      method: "POST", headers: { "content-type": "application/json", "stripe-signature": signature }, body: payload,
    });
    return { status: res.status, body: await res.json() };
  }
  assert.equal((await send("active", { secret: "incorrect_fixture" })).status, 400);
  assert.deepEqual(await send("active"), { status: 200, body: { received: true, duplicate: false } });
  assert.deepEqual(await send("active", { path: "after-reload" }), { status: 200, body: { received: true, duplicate: true } });
  assert.equal((await send("canceled")).status, 409);
  const { rows } = await db.query("SELECT payload->'data'->'object'->>'status' AS status FROM aca_stripe_event_inbox");
  assert.deepEqual(rows, [{ status: "active" }]);
});
