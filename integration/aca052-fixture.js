"use strict";
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { Pool } = require("pg");

async function openFixture(t, name) {
  assert.match(process.env.PGHOST || "", /^\//, "Use a private disposable PostgreSQL socket");
  assert.match(process.env.PGPORT || "", /^\d+$/);
  const pool = new Pool({ database: `aca052_test_${name}`, connectionTimeoutMillis: 3000, statement_timeout: 10000 });
  t.after(() => pool.end());
  await pool.query(`
    CREATE TABLE public.master_tenants(id integer PRIMARY KEY);
    INSERT INTO public.master_tenants VALUES (1),(2);
    CREATE EXTENSION vector;
    CREATE TABLE public.kb_entries(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      tenant_id bigint NOT NULL, query_text text, answer text, embedding vector(10));`);
  for (const migration of [
    "007_secure_voice_routing.sql", "009_customer_requests.sql", "011_verified_business_login.sql",
    "draft_aca_partner_ownership_onboarding.sql", "draft_aca_partner_ownership_final_closure.sql",
    "draft_aca_partner_inactive.sql", "draft_aca_whatsapp_inbound.sql",
    "draft_aca_whatsapp_conversation.sql", "draft_aca_whatsapp_delivery.sql",
    "draft_aca_whatsapp_reminders.sql", "draft_aca_whatsapp_staff_handoff.sql"
  ]) {
    await pool.query(readFileSync(join(__dirname, "..", "migrations", migration), "utf8"));
  }
  await pool.query(`
    INSERT INTO public.aca_business_identities(email,tenant_id,verified_at,is_active) VALUES
      ('fixture-a@example.invalid',1,now(),true),('fixture-b@example.invalid',1,now(),true),
      ('fixture-c@example.invalid',2,now(),true);
    INSERT INTO public.aca_whatsapp_bindings VALUES ('100','200',1,true),('100','201',2,true);
    INSERT INTO public.aca_whatsapp_consents VALUES
      ('100','200',1,'14165550101',true,now()),('100','201',2,'14165550101',true,now());`);
  const { rows } = await pool.query("SELECT current_setting('server_version') AS postgres, extversion AS pgvector FROM pg_extension WHERE extname='vector'");
  t.diagnostic(JSON.stringify({ ...rows[0], node: process.version }));
  return pool;
}
module.exports = { openFixture };
