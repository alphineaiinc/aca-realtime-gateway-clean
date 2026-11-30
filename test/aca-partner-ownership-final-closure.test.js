"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { isAbsolute, join } = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const jwt = require("jsonwebtoken");
const { Client } = require("pg");
const { recordPartnerOwnership } = require("../src/security/partnerOwnershipOnboarding");

const socket = process.env.ACA_OWNERSHIP_FIXTURE_SOCKET;
const secret = "synthetic-ownership-fixture-only";
const subject = "verified-owner@example.test";
const alternative = "alternative-owner@example.test";
const text = "Synthetic exact-candidate agreement.";
const digest = createHash("sha256").update(text).digest("hex");
const acceptance = { explicit: true, version: "fixture-v2", digest };
const upgrade = "draft_aca_partner_ownership_final_closure.sql";
const rollback = "rollback_draft_aca_partner_ownership_final_closure.sql";
const migration = name => readFileSync(join(__dirname, "../migrations", name), "utf8");
const call = "SELECT public.aca_record_partner_ownership($1,$2,$3,$4,$5,$6)";
const params = exp => [1, subject, exp, acceptance.version, digest, true];
const deadline = () => Math.floor(Date.now() / 1000) + 60;

function sign(exp, sub = subject, tenant = 1) {
  return jwt.sign({ purpose: "verified_business", tenant_id: tenant, exp }, secret, {
    algorithm: "HS256", issuer: "alphine-ai", audience: "aca-business", subject: sub,
  });
}

async function open(database) {
  assert.ok(socket && isAbsolute(socket), "set ACA_OWNERSHIP_FIXTURE_SOCKET to an isolated Unix socket directory");
  const client = new Client({
    host: socket, port: 55433, database, user: "aca_fixture_operator", password: "",
    ssl: false, connectionTimeoutMillis: 3000, statement_timeout: 12000,
  });
  await client.connect();
  return client;
}

function submit(client, exp = deadline(), sub = subject, tenant = 1) {
  return recordPartnerOwnership({ token: sign(exp, sub, tenant), secret, acceptance,
    transact: async work => {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      try {
        const result = await work(client.query.bind(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    },
  });
}

async function awaitBlocked(observer, waiter, ...blockers) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const { rows: [{ waiting }] } = await observer.query(
      "SELECT $2::integer[] && pg_blocking_pids($1::integer) AS waiting",
      [waiter.processID, blockers.map(client => client.processID)]
    );
    if (waiting) return;
    await pause(20);
  }
  assert.fail("fixture did not observe a blocked PostgreSQL session");
}

async function waitUntil(observer, instant) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows: [{ expired }] } = await observer.query(
      "SELECT clock_timestamp() >= to_timestamp($1) AS expired", [instant]
    );
    if (expired) return;
    await pause(25);
  }
  assert.fail("fixture expiry did not elapse");
}

test("transactional final closure on independent PostgreSQL sessions", { skip: !socket }, async t => {
  const control = await open("postgres");
  const database = "aca_ownership_fixture_" + randomBytes(8).toString("hex");
  await control.query("CREATE DATABASE " + database);
  await control.end();
  const admin = await open(database);
  const blocker = await open(database);
  const writer = await open(database);
  const contender = await open(database);
  t.after(() => Promise.all([admin.end(), blocker.end(), writer.end(), contender.end()]));

  await admin.query(`CREATE TABLE public.master_tenants(id integer PRIMARY KEY);
    INSERT INTO public.master_tenants VALUES (1),(2)`);
  await admin.query(migration("011_verified_business_login.sql"));
  await admin.query(migration("draft_aca_partner_ownership_onboarding.sql"));
  await admin.query(`INSERT INTO public.aca_business_identities VALUES
    ($1,1,NOW(),TRUE),($2,1,NOW(),TRUE)`, [subject, alternative]);
  await admin.query("INSERT INTO public.aca_partner_agreement_versions VALUES ($1,$2,$3,true)",
    [acceptance.version, text, digest]);
  await admin.query(`INSERT INTO public.aca_partner_ownership_approvals
    SELECT tenant_id,email,$1,$2,clock_timestamp()+interval '10 minutes',false
    FROM public.aca_business_identities`, [acceptance.version, digest]);

  async function zeroWrites() {
    const { rows: [counts] } = await admin.query(`SELECT
      (SELECT count(*)::int FROM public.aca_partner_ownership) AS ownership,
      (SELECT count(*)::int FROM public.aca_partner_ownership_acceptances) AS consent`);
    assert.deepEqual(counts, { ownership: 0, consent: 0 });
  }
  const storedRows = () => admin.query(`SELECT tenant_id,subject,agreement_version,agreement_digest,explicit,accepted_at
    FROM public.aca_partner_ownership_acceptances JOIN public.aca_partner_ownership USING (tenant_id,subject)`);
  const noSubjectKeys = async () => {
    const { rowCount } = await admin.query(`SELECT 1 FROM pg_constraint WHERE conname IN
      ('aca_partner_ownership_subject_key','aca_partner_ownership_acceptances_subject_key')`);
    assert.equal(rowCount, 0);
  };

  await t.test("forward migration and rollback preserve predecessor data and avoid imposing subject-only uniqueness", async () => {
    await admin.query(`INSERT INTO public.aca_partner_ownership_acceptances
      VALUES (1,$1,$2,$3,true,clock_timestamp())`, [subject, acceptance.version, digest]);
    await admin.query("INSERT INTO public.aca_partner_ownership VALUES (1,$1)", [subject]);
    const before = (await storedRows()).rows;
    assert.equal(before.length, 1);
    await admin.query(migration(upgrade));
    await noSubjectKeys();
    assert.deepEqual((await storedRows()).rows, before);
    await admin.query(migration(rollback));
    assert.deepEqual((await storedRows()).rows, before);
    await assert.rejects(admin.query(call, params(deadline())), { code: "42883" });
    const { rowCount } = await admin.query(`SELECT 1 FROM pg_constraint WHERE conname IN
      ('aca_partner_ownership_subject_key','aca_partner_ownership_acceptances_subject_key')`);
    assert.equal(rowCount, 2);
    await admin.query(migration(upgrade));
    await noSubjectKeys();
    await admin.query("TRUNCATE public.aca_partner_ownership,public.aca_partner_ownership_acceptances");
  });

  const writerRole = database + "_writer";
  await admin.query("CREATE ROLE " + writerRole + " NOLOGIN");
  await writer.query("SET SESSION AUTHORIZATION " + writerRole);
  await contender.query("SET SESSION AUTHORIZATION " + writerRole);

  await t.test("writer can execute only after grant and cannot read or modify protected tables", async () => {
    await assert.rejects(writer.query(call, params(deadline())), { code: "42501" });
    await admin.query(`GRANT EXECUTE ON FUNCTION public.aca_record_partner_ownership(integer,text,bigint,text,text,boolean)
      TO ${writerRole}`);
    for (const sql of [
      "SELECT * FROM public.aca_partner_ownership_approvals",
      "SELECT * FROM public.aca_partner_agreement_versions",
      "UPDATE public.aca_partner_ownership_approvals SET revoked=false",
      "UPDATE public.aca_business_identities SET is_active=true",
      "UPDATE public.aca_partner_agreement_versions SET adopted=true",
      "INSERT INTO public.aca_partner_ownership_acceptances DEFAULT VALUES",
      "INSERT INTO public.aca_partner_ownership DEFAULT VALUES",
      "TRUNCATE public.aca_partner_ownership",
    ]) await assert.rejects(writer.query(sql), { code: "42501" });
    assert.equal((await submit(writer, deadline(), subject, 2)).reason, "ownership_approval_unavailable");
    await zeroWrites();
  });

  async function lockedAttempt(lock, run, afterBlocked = async () => {}) {
    await blocker.query("BEGIN");
    let result;
    try {
      await blocker.query(lock);
      result = run();
      // Attach a rejection handler before observing the independent backend's wait.
      result.catch(() => {});
      await awaitBlocked(admin, writer, blocker);
      await afterBlocked();
      await blocker.query("COMMIT");
      return await result;
    } finally {
      await blocker.query("ROLLBACK");
      if (result) await result.catch(() => {});
    }
  }

  await t.test("token expiry while blocked on a tenant row prevents ownership", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3;
    const response = await lockedAttempt("SELECT id FROM public.master_tenants WHERE id=1 FOR UPDATE",
      () => submit(writer, exp), () => waitUntil(admin, exp));
    assert.deepEqual(response, { ok: false, reason: "identity_required", issuanceEnabled: false });
    await zeroWrites();
  });

  await t.test("approval expiry while blocked on approval row prevents ownership", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3;
    await admin.query("UPDATE public.aca_partner_ownership_approvals SET expires_at=to_timestamp($1) WHERE subject=$2", [exp, subject]);
    const response = await lockedAttempt(`SELECT subject FROM public.aca_partner_ownership_approvals
      WHERE subject='verified-owner@example.test' FOR UPDATE`, () => submit(writer), () => waitUntil(admin, exp));
    assert.equal(response.reason, "ownership_or_agreement_denied");
    await zeroWrites();
    await admin.query("UPDATE public.aca_partner_ownership_approvals SET expires_at=clock_timestamp()+interval '10 minutes'");
  });

  await t.test("authorization expiring during a write-side lock rolls back the inserted consent", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3;
    const response = await lockedAttempt("LOCK TABLE public.aca_partner_ownership IN SHARE MODE",
      () => submit(writer, exp), () => waitUntil(admin, exp));
    assert.equal(response.reason, "identity_required");
    await zeroWrites();
  });

  await t.test("committed revocation and deactivation win when they hold the relevant row first", async () => {
    const revoked = await lockedAttempt(`UPDATE public.aca_partner_ownership_approvals SET revoked=true
      WHERE subject='verified-owner@example.test'`, () => submit(writer));
    assert.equal(revoked.reason, "ownership_or_agreement_denied");
    await admin.query("UPDATE public.aca_partner_ownership_approvals SET revoked=false");
    const deactivated = await lockedAttempt(`UPDATE public.aca_business_identities SET is_active=false
      WHERE email='verified-owner@example.test'`, () => submit(writer));
    assert.equal(deactivated.reason, "ownership_approval_unavailable");
    await zeroWrites();
    await admin.query("UPDATE public.aca_business_identities SET is_active=true");
  });

  await t.test("competing approved owners on two concurrently active sessions serialize by tenant", async () => {
    await blocker.query("BEGIN");
    let attempts = [];
    try {
      await blocker.query("SELECT id FROM public.master_tenants WHERE id=1 FOR UPDATE");
      const first = submit(writer);
      first.catch(() => {});
      attempts.push(first);
      await awaitBlocked(admin, writer, blocker);
      attempts.push(submit(contender, deadline(), alternative));
      const outcomes = Promise.all(attempts);
      outcomes.catch(() => {});
      // PostgreSQL may report the holder, the earlier waiter, or both.
      await awaitBlocked(admin, contender, blocker, writer);
      await blocker.query("COMMIT");
      const result = await outcomes;
      assert.equal(result.filter(x => x.ok).length, 1);
      assert.equal(result.filter(x => x.reason === "ownership_conflict").length, 1);
      assert.ok(result.every(x => x.issuanceEnabled === false));
      assert.equal((await storedRows()).rows.length, 1);
    } finally {
      await blocker.query("ROLLBACK");
      await Promise.allSettled(attempts);
    }
  });
});
