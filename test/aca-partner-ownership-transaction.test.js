"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const jwt = require("jsonwebtoken");
const { PGlite } = require("@electric-sql/pglite");
const { recordPartnerOwnership } = require("../src/security/partnerOwnershipOnboarding");

const secret = "synthetic-offline-ownership-verification-only";
const text = "Synthetic partner terms for an isolated fixture.";
const digest = createHash("sha256").update(text, "utf8").digest("hex");
const consent = Object.freeze({ explicit: true, version: "fixture-v1", digest });
const identities = [
  ["owner@example.test", 1, true], ["other@example.test", 1, true],
  ["unapproved@example.test", 2, true], ["revoked@example.test", 2, true],
  ["expired@example.test", 2, true], ["inactive@example.test", 2, false],
  ["unadopted@example.test", 2, true],
];

function token(tenantId = 1, subject = "owner@example.test", changes = {}, options = {}) {
  return jwt.sign({ tenant_id: tenantId, purpose: "verified_business", ...changes }, secret, {
    algorithm: "HS256", issuer: "alphine-ai", audience: "aca-business", subject, expiresIn: 120, ...options,
  });
}

async function seed(t, path) {
  const db = new PGlite(path);
  t.after(async () => { if (!db.closed) await db.close(); });
  await db.exec("CREATE TABLE public.master_tenants(id INTEGER PRIMARY KEY); INSERT INTO public.master_tenants VALUES (1),(2)");
  for (const migration of ["011_verified_business_login.sql", "draft_aca_partner_ownership_onboarding.sql",
    "draft_aca_partner_ownership_final_closure.sql"]) {
    await db.exec(readFileSync(join(__dirname, "../migrations", migration), "utf8"));
  }
  for (const identity of identities) {
    await db.query("INSERT INTO public.aca_business_identities VALUES ($1,$2,clock_timestamp(),$3)", identity);
  }
  await db.query(
    "INSERT INTO public.aca_partner_agreement_versions VALUES ($1,$2,$3,true),($4,$2,$3,false)",
    [consent.version, text, digest, "unadopted-v1"]
  );
  await db.query(`INSERT INTO public.aca_partner_ownership_approvals
    SELECT tenant_id, email, CASE WHEN email='unadopted@example.test' THEN 'unadopted-v1' ELSE $1 END,
      $2, clock_timestamp() + CASE WHEN email='expired@example.test' THEN interval '-1 minute' ELSE interval '10 minutes' END,
      email='revoked@example.test'
    FROM public.aca_business_identities WHERE email<>'unapproved@example.test'`, [consent.version, digest]);
  return db;
}

function submit(db, credential = token(), acceptance = consent) {
  return recordPartnerOwnership({ token: credential, secret, acceptance,
    transact: work => db.transaction(tx => work(tx.query.bind(tx))) });
}

async function counts(db) {
  const { rows: [row] } = await db.query(`SELECT
    (SELECT count(*)::int FROM public.aca_partner_ownership) AS owners,
    (SELECT count(*)::int FROM public.aca_partner_ownership_acceptances) AS acceptances`);
  return row;
}

test("ownership approval is retrieved for the verified tenant and subject", async t => {
  const db = await seed(t);
  for (const credential of [
    token(2), token(2, "unapproved@example.test"), token(2, "inactive@example.test"),
    token(1, "OWNER@example.test"), token(2, "revoked@example.test"), token(2, "expired@example.test"),
  ]) {
    const result = await submit(db, credential, { ...consent,
      tenantId: 1, subject: "owner@example.test", approval: { revoked: false } });
    assert.equal(result.ok, false);
    assert.equal(result.issuanceEnabled, false);
  }
  assert.equal((await submit(db, token(1, "owner@example.test", { purpose: "platform_admin" }))).reason, "identity_required");
  assert.equal((await submit(db, token(1, "owner@example.test", {}, { expiresIn: -1 }))).reason, "identity_required");
  assert.deepEqual(await counts(db), { owners: 0, acceptances: 0 });
});

test("explicit consent must match the immutable approved agreement version and digest", async t => {
  const db = await seed(t);
  const wrongDigest = "0".repeat(64);
  for (const acceptance of [
    null, { ...consent, explicit: false }, { ...consent, explicit: "true" },
    { ...consent, version: "unadopted-v1" }, { ...consent, digest: wrongDigest },
  ]) {
    assert.equal((await submit(db, token(), acceptance)).ok, false);
  }
  assert.equal((await submit(db, token(2, "unadopted@example.test"), { ...consent, version: "unadopted-v1" })).ok, false);
  await assert.rejects(db.query(
    "INSERT INTO public.aca_partner_agreement_versions VALUES ('broken',$1,$2,true)", [text, wrongDigest]
  ), { code: "23514" });
  await assert.rejects(db.query("UPDATE public.aca_partner_agreement_versions SET agreement_text='altered'"), { code: "55000" });
  await assert.rejects(db.query("DELETE FROM public.aca_partner_agreement_versions WHERE version=$1", [consent.version]), { code: "55000" });
  assert.deepEqual(await counts(db), { owners: 0, acceptances: 0 });
});

test("concurrent submissions cannot commit duplicate or competing owners", async t => {
  const db = await seed(t);
  const results = await Promise.all([
    submit(db), submit(db), submit(db, token(1, "other@example.test")),
  ]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.filter(result => result.reason === "ownership_conflict").length, 2);
  assert.deepEqual(results.find(result => result.ok),
    { ok: true, status: "ownership_recorded", issuanceEnabled: false });
  assert.deepEqual(await counts(db), { owners: 1, acceptances: 1 });
  await assert.rejects(db.query(`INSERT INTO public.aca_partner_ownership_acceptances
    (tenant_id,subject,agreement_version,agreement_digest,explicit,accepted_at)
    VALUES (1,'other@example.test',$1,$2,TRUE,clock_timestamp())`, [consent.version, digest]), { code: "23505" });
  await assert.rejects(db.query(`INSERT INTO public.aca_partner_ownership
    SELECT tenant_id,subject FROM public.aca_partner_ownership_acceptances`), { code: "23505" });
});

test("failure after acceptance rolls back both writes and leaves the approval retryable", async t => {
  const db = await seed(t);
  await db.exec(`CREATE FUNCTION fixture_abort_ownership() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.aca_partner_ownership_acceptances WHERE tenant_id=NEW.tenant_id) THEN
        RAISE EXCEPTION 'fixture ordering failure';
      END IF;
      RAISE EXCEPTION 'fixture ownership insert failure';
    END $$;
    CREATE TRIGGER fixture_abort BEFORE INSERT ON public.aca_partner_ownership
    FOR EACH ROW EXECUTE FUNCTION fixture_abort_ownership();`);
  await assert.rejects(submit(db), /fixture ownership insert failure/);
  assert.deepEqual(await counts(db), { owners: 0, acceptances: 0 });
  await db.exec("DROP TRIGGER fixture_abort ON public.aca_partner_ownership");
  assert.equal((await submit(db)).ok, true);
  assert.deepEqual(await counts(db), { owners: 1, acceptances: 1 });
});

test("ownership and the exact consent binding survive database reopening with issuance disabled", async t => {
  const directory = await mkdtemp(join(tmpdir(), "aca-partner-ownership-fixture-"));
  try {
    const db = await seed(t, directory);
    try {
      const result = await submit(db, token(), { ...consent, tenantId: 2, subject: "unapproved@example.test" });
      assert.deepEqual(result, { ok: true, status: "ownership_recorded", issuanceEnabled: false });
    } finally {
      await db.close();
    }

    const reopened = new PGlite(directory);
    try {
      const { rows } = await reopened.query(`SELECT o.tenant_id, o.subject, a.agreement_version, a.agreement_digest, a.explicit
        FROM public.aca_partner_ownership o
        JOIN public.aca_partner_ownership_acceptances a USING (tenant_id,subject)`);
      assert.deepEqual(rows, [{ tenant_id: 1, subject: "owner@example.test", agreement_version: consent.version,
        agreement_digest: digest, explicit: true }]);
      assert.equal((await submit(reopened)).reason, "ownership_conflict");
      assert.deepEqual(await counts(reopened), { owners: 1, acceptances: 1 });
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
