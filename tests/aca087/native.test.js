"use strict";
const { after, test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, randomBytes, sign } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { Pool } = require("pg");
const { createInactiveOnboarding, grantBytes } = require("../../src/partner/partnerOnboarding");

assert.match(process.env.PGHOST || "", /^\//, "Require a private local PostgreSQL socket");
assert.match(process.env.PGDATABASE || "", /^aca087_test_/, "Require a disposable ACA087 database");
const options = { connectionTimeoutMillis: 3000, statement_timeout: 12000 };
const admin = new Pool(options);
const owner = new Pool({ ...options, user: "aca087_approval" });
const registration = new Pool({ ...options, user: "aca087_registration" });
const unrelated = new Pool({ ...options, user: "aca087_unrelated" });
after(() => Promise.all([admin.end(), owner.end(), registration.end(), unrelated.end()]));

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const bytes = Buffer.from("synthetic agreement");
const digest = createHash("sha256").update(bytes).digest("hex");
const ownerPublicKey = publicKey.export({ type: "spki", format: "pem" });
const issueSql = `INSERT INTO public.aca_partner_owner_approvals
 (grant_id, tenant_id, subject_email, partner_kind, agreement_version, agreement_digest, grant_digest, expires_at)
 VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8))`;
const registrationSql = "SELECT * FROM public.aca087_register_inactive($1,$2,$3,$4,$5,$6,$7,$8,$9)";
const receiptSql = "SELECT * FROM public.aca087_inactive_receipt($1,$2,$3,$4,$5,$6,$7,$8)";
const denied = { code: "PARTNER_ONBOARDING_DENIED" };
let nextTenant = 100;

async function identity() {
  const tenantId = nextTenant++;
  const subject = `tenant-${tenantId}@example.test`;
  await admin.query("INSERT INTO public.master_tenants VALUES ($1)", [tenantId]);
  await admin.query("INSERT INTO public.aca_business_identities VALUES ($1,$2,clock_timestamp(),true)", [subject, tenantId]);
  return { tenantId, subject };
}
async function grantFor(member, lifetime = 120) {
  const { rows: [{ seconds }] } = await admin.query("SELECT floor(extract(epoch FROM clock_timestamp()))::int AS seconds");
  return { ...member, id: randomBytes(16).toString("hex"), kind: "reseller",
    agreementVersion: "1", agreementDigest: digest, expiresAt: seconds + lifetime };
}
function args(grant) {
  return [grant.id, grant.tenantId, grant.subject, grant.kind, grant.agreementVersion, grant.agreementDigest,
    createHash("sha256").update(grantBytes(grant)).digest("hex"), grant.expiresAt];
}
async function fixture(member = null, lifetime = 120) {
  const grant = await grantFor(member || await identity(), lifetime);
  await owner.query(issueSql, args(grant));
  return grant;
}
function submit(grant, pool = registration, tokenExpiry = grant.expiresAt + 120) {
  const register = createInactiveOnboarding({
    pool, ownerPublicKey, adoptedAgreement: { bytes, version: "1", digest },
    verifyBusinessToken: async () => ({ purpose: "verified_business", sub: grant.subject,
      tenant_id: grant.tenantId, exp: tokenExpiry })
  });
  return register({ grant, signature: sign(null, grantBytes(grant), privateKey).toString("hex"),
    acceptance: { accepted: true, version: "1", digest } });
}
async function consumed(grant) {
  const { rows: [{ used }] } = await admin.query(
    "SELECT consumed_at IS NOT NULL AS used FROM public.aca_partner_owner_approvals WHERE grant_id=$1", [grant.id]);
  return used;
}
async function revoke(grant, connection = owner) {
  await connection.query("UPDATE public.aca_partner_owner_approvals SET revoked_at=clock_timestamp() WHERE grant_id=$1", [grant.id]);
}
async function verifyBlocked(client, pid, t) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows: [{ blocked }] } = await admin.query("SELECT $1 = ANY(pg_blocking_pids($2)) AS blocked",
      [client.processID, pid]);
    if (blocked) {
      t.diagnostic(`pg_blocking_pids: ${pid} waited for ${client.processID}`);
      return;
    }
    await delay(10);
  }
  assert.fail("The independent registration session did not wait for the expected lock");
}
// Pin one caller to its own PostgreSQL session so the blocking relationship is observable.
function pinned(client) {
  return { connect: async () => ({ query: client.query.bind(client), release() {} }) };
}
async function whileLocked(pool, lock, waiting, finish, t) {
  const blocker = await pool.connect();
  const waiter = await registration.connect();
  try {
    await blocker.query("BEGIN");
    await lock(blocker);
    const outcome = waiting(waiter).then(value => ({ value }), error => ({ error }));
    try {
      await verifyBlocked(blocker, waiter.processID, t);
      await finish();
      await blocker.query("COMMIT");
    } finally {
      await blocker.query("ROLLBACK");
      await outcome;
    }
    return await outcome;
  } finally {
    waiter.release();
    blocker.release();
  }
}

test("migration compatibility and authoritative identity constraints", async t => {
  const { rows: [row] } = await admin.query(`SELECT current_setting('server_version') AS version,
   pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conrelid='public.aca_business_identities'::regclass AND contype='p')) AS pk,
   pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conrelid='public.aca_business_identities'::regclass AND contype='f')) AS fk,
   to_regprocedure('public.aca_record_partner_ownership(integer,text,bigint,text,text,boolean)') IS NOT NULL AS coexists`);
  assert.equal(row.pk, "PRIMARY KEY (email)");
  assert.match(row.fk, /master_tenants\(id\) ON DELETE RESTRICT/);
  assert.equal(row.coexists, true);
  const member = await identity();
  await assert.rejects(admin.query("INSERT INTO public.aca_business_identities VALUES ('Upper@example.test',$1,now(),true)", [member.tenantId]), { code: "23514" });
  t.diagnostic(`PostgreSQL ${row.version}, Node ${process.version}; 011 identity and both ownership drafts applied before ACA087`);
});
test("atomic inactive registration through the restricted adapter", async () => {
  const grant = await fixture();
  const result = await submit(grant);
  assert.equal(result.status, "inactive");
  assert.equal(await consumed(grant), true);
  assert.deepEqual((await registration.query(receiptSql, [...args(grant).slice(0, 7), result.registrationId])).rows,
    [{ registration_id: result.registrationId, status: "inactive" }]);
});
test("cross-tenant association fails both at issue and at registration", async () => {
  const grant = await fixture();
  const other = await identity();
  const mismatched = { ...await grantFor(grant), tenantId: other.tenantId };
  await assert.rejects(owner.query(issueSql, args(mismatched)), { code: "23503" });
  await assert.rejects(submit({ ...grant, ...other }), denied);
  assert.equal(await consumed(grant), false);
});
test("identity reassignment, renaming and deletion cannot break a durable registration", async () => {
  const grant = await fixture();
  await submit(grant);
  const other = await identity();
  await assert.rejects(admin.query("UPDATE public.aca_business_identities SET tenant_id=$1 WHERE email=$2", [other.tenantId, grant.subject]), { code: "23503" });
  await assert.rejects(admin.query("UPDATE public.aca_business_identities SET email='replacement@example.test' WHERE email=$1", [grant.subject]), { code: "23503" });
  await assert.rejects(admin.query("DELETE FROM public.aca_business_identities WHERE email=$1", [grant.subject]), { code: "23503" });
});
test("issuance rejects more than 900 seconds of approval lifetime", async () => {
  await assert.rejects(fixture(null, 902), { code: "23514" });
});
test("expired, future-issued, revoked and inactive identity approvals fail closed", async () => {
  const expired = await fixture();
  await admin.query("UPDATE public.aca_partner_owner_approvals SET issued_at=now()-interval '2 minutes', expires_at=now()-interval '1 minute' WHERE grant_id=$1", [expired.id]);
  expired.expiresAt = Number((await admin.query("SELECT extract(epoch FROM date_trunc('second',expires_at)) AS expiry FROM public.aca_partner_owner_approvals WHERE grant_id=$1", [expired.id])).rows[0].expiry);
  await admin.query("UPDATE public.aca_partner_owner_approvals SET expires_at=to_timestamp($2),grant_digest=$3 WHERE grant_id=$1", [expired.id, expired.expiresAt, args(expired)[6]]);
  const future = await fixture();
  await admin.query("UPDATE public.aca_partner_owner_approvals SET issued_at=now()+interval '10 seconds' WHERE grant_id=$1", [future.id]);
  const revoked = await fixture();
  await revoke(revoked);
  const inactive = await fixture();
  await admin.query("UPDATE public.aca_business_identities SET is_active=false WHERE email=$1", [inactive.subject]);
  for (const grant of [expired, future, revoked, inactive]) {
    await assert.rejects(submit(grant), denied);
    assert.equal(await consumed(grant), false);
  }
});
test("signed and persisted expiry must match even with the same stored digest", async () => {
  const grant = await fixture();
  await admin.query("UPDATE public.aca_partner_owner_approvals SET expires_at=expires_at+interval '1 second' WHERE grant_id=$1", [grant.id]);
  await assert.rejects(submit(grant), denied);
  assert.equal(await consumed(grant), false);
});
for (const same of [true, false]) {
  test(`independent concurrent sessions using ${same ? "the same grant" : "separate grants for one tenant"}`, async t => {
    const first = await fixture();
    const second = same ? first : await fixture(first);
    const outcome = await whileLocked(registration,
      async client => assert.equal((await client.query(registrationSql, [...args(first), first.expiresAt + 120])).rowCount, 1),
      client => submit(second, pinned(client)), async () => {}, t);
    assert.equal(outcome.error?.code, denied.code);
    assert.equal(await consumed(first), true);
    assert.equal(await consumed(second), same);
    assert.equal((await admin.query("SELECT * FROM public.aca_partner_inactive_registrations WHERE tenant_id=$1", [first.tenantId])).rowCount, 1);
  });
}
test("duplicate prevention survives replacement of the connection pool", async () => {
  const grant = await fixture();
  await submit(grant);
  const duplicate = await fixture(grant);
  const replacement = new Pool({ ...options, user: "aca087_registration" });
  try {
    await assert.rejects(submit(duplicate, replacement), denied);
    assert.equal(await consumed(duplicate), false);
  } finally { await replacement.end(); }
});
test("a failed registration insert rolls back approval consumption", async () => {
  const grant = await fixture();
  // A trigger creates an insert-side failure independently of duplicate detection.
  await admin.query(`CREATE FUNCTION public.aca087_fixture_failure() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'synthetic write failure'; END $$;
    CREATE TRIGGER aca087_fixture_failure BEFORE INSERT ON public.aca_partner_inactive_registrations
    FOR EACH ROW EXECUTE FUNCTION public.aca087_fixture_failure()`);
  try {
    await assert.rejects(submit(grant), denied);
    assert.equal(await consumed(grant), false);
    assert.equal((await admin.query("SELECT * FROM public.aca_partner_inactive_registrations WHERE grant_id=$1", [grant.id])).rowCount, 0);
  } finally {
    await admin.query(`DROP TRIGGER aca087_fixture_failure ON public.aca_partner_inactive_registrations;
      DROP FUNCTION public.aca087_fixture_failure()`);
  }
  assert.equal((await submit(grant)).status, "inactive");
});
test("revocation committed while the registration waits is observed", async t => {
  const grant = await fixture();
  const outcome = await whileLocked(owner, client => revoke(grant, client),
    client => submit(grant, pinned(client)), async () => {}, t);
  assert.equal(outcome.error?.code, denied.code);
  assert.equal(await consumed(grant), false);
});
test("expiry during an approval lock wait uses database wall time", async t => {
  const grant = await fixture(null, 4);
  const outcome = await whileLocked(admin,
    client => client.query("SELECT grant_id FROM public.aca_partner_owner_approvals WHERE grant_id=$1 FOR UPDATE", [grant.id]),
    client => submit(grant, pinned(client)),
    () => admin.query("SELECT pg_sleep(greatest(0,$1-extract(epoch FROM clock_timestamp()))+0.05)", [grant.expiresAt]), t);
  assert.equal(outcome.error?.code, denied.code);
  assert.equal(await consumed(grant), false);
});
test("direct SQL cannot create registrations or use altered owner terms", async () => {
  const grant = await fixture();
  await assert.rejects(registration.query("INSERT INTO public.aca_partner_inactive_registrations DEFAULT VALUES"), { code: "42501" });
  const altered = args(grant);
  altered[3] = "referral";
  assert.equal((await registration.query(registrationSql, [...altered, grant.expiresAt + 120])).rowCount, 0);
  assert.equal(await consumed(grant), false);
});
test("approval and registration roles cannot alter protected fields or cross duties", async () => {
  const grant = await fixture();
  await assert.rejects(registration.query(issueSql, args(grant)), { code: "42501" });
  await assert.rejects(owner.query(registrationSql, [...args(grant), grant.expiresAt + 120]), { code: "42501" });
  for (const role of [owner, registration]) {
    for (const field of ["grant_id", "tenant_id", "subject_email", "grant_digest", "issued_at", "expires_at", "consumed_at"]) {
      // Identifiers come from the fixed allowlist above.
      await assert.rejects(role.query(`UPDATE public.aca_partner_owner_approvals SET ${field}=DEFAULT`), { code: "42501" });
    }
  }
  await assert.rejects(revoke(grant, registration), { code: "42501" });
  await revoke(grant);
  await assert.rejects(owner.query("UPDATE public.aca_partner_owner_approvals SET revoked_at=NULL"), { code: "P0001" });
});
test("activation, credential creation, commissions and payouts are denied", async () => {
  for (const sql of [
    "UPDATE public.aca_partner_inactive_registrations SET status='active'",
    "INSERT INTO public.partners DEFAULT VALUES",
    "UPDATE public.partners SET jwt_secret='synthetic'",
    "INSERT INTO public.partner_rewards_ledger DEFAULT VALUES",
    "UPDATE public.partner_referrals SET reward_status='approved'",
    "INSERT INTO public.partner_payouts DEFAULT VALUES"
  ]) await assert.rejects(registration.query(sql), { code: "42501" });
});
test("lost commit acknowledgment reconciles a durable PostgreSQL receipt from a fresh session", async t => {
  const grant = await fixture();
  const acquired = [];
  const released = [];
  let commits = 0;
  const pool = { async connect() {
    const client = await registration.connect();
    acquired.push(client.processID);
    return {
      async query(sql, values) {
        const result = await client.query(sql, values);
        if (sql === "COMMIT") {
          commits++;
          throw Error("synthetic lost acknowledgment after native COMMIT");
        }
        return result;
      },
      release(discard) { released.push(discard); client.release(discard); }
    };
  } };
  const result = await submit(grant, pool);
  assert.equal(result.status, "inactive");
  assert.equal(commits, 1);
  assert.equal(await consumed(grant), true);
  assert.deepEqual(released, [true, undefined]);
  assert.equal(acquired.length, 2);
  assert.notEqual(acquired[0], acquired[1]);
  const receiptArgs = [...args(grant).slice(0, 7), result.registrationId];
  for (let i = 0; i < receiptArgs.length; i++) {
    const different = [...receiptArgs];
    different[i] = i === 1 ? grant.tenantId + 1 : i === 7 ? String(Number(result.registrationId) + 1) : "different";
    assert.equal((await registration.query(receiptSql, different)).rowCount, 0);
  }
  t.diagnostic(`native commit pid ${acquired[0]}, independent receipt pid ${acquired[1]}, one COMMIT`);
});
test("effective restricted-role, ownership, inherited and PUBLIC privileges", async t => {
  const { rows } = await admin.query(`SELECT r.rolname, r.rolsuper, r.rolcreaterole,
    has_schema_privilege(r.oid,'public','CREATE') AS schema_create,
    has_table_privilege(r.oid,'public.master_tenants','SELECT') AS tenant_read,
    has_any_column_privilege(r.oid,'public.aca_business_identities','SELECT') AS identity_read,
    has_any_column_privilege(r.oid,'public.aca_partner_owner_approvals','INSERT,UPDATE') AS approval_write,
    has_table_privilege(r.oid,'public.aca_partner_inactive_registrations','INSERT,UPDATE,DELETE,SELECT') AS registration_access,
    pg_has_role(r.oid,'aca087_ddl','MEMBER') AS ddl_member,
    EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid) AS role_membership
    FROM pg_roles r WHERE r.rolname IN ('aca087_registration','aca087_approval','aca087_unrelated') ORDER BY r.rolname`);
  assert.equal(rows.length, 3);
  for (const { rolname, approval_write, ...flags } of rows) {
    assert.equal(approval_write, rolname === "aca087_approval");
    assert.ok(Object.values(flags).every(value => value === false));
  }
  const { rows: routines } = await admin.query(`SELECT p.proname, p.prosecdef, p.proconfig, r.rolname AS owner,
    has_function_privilege('aca087_registration',p.oid,'EXECUTE') AS registration_execute,
    has_function_privilege('aca087_approval',p.oid,'EXECUTE') AS approval_execute,
    has_function_privilege('aca087_unrelated',p.oid,'EXECUTE') AS unrelated_execute,
    EXISTS(SELECT FROM aclexplode(p.proacl) WHERE grantee=0) AS public_grant
    FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
    WHERE pronamespace='public'::regnamespace AND p.proname IN ('aca087_register_inactive','aca087_inactive_receipt')
    ORDER BY p.proname`);
  assert.equal(routines.length, 2);
  for (const { proname, ...flags } of routines) assert.deepEqual(flags, {
    prosecdef: true, proconfig: ["search_path=pg_catalog, pg_temp"], owner: "aca087_ddl",
    registration_execute: true, approval_execute: false, unrelated_execute: false, public_grant: false
  }, proname);
  const { rows: [{ publicObjects }] } = await admin.query(`SELECT count(*)::int AS "publicObjects" FROM pg_class c,
    LATERAL aclexplode(c.relacl) AS a WHERE c.relnamespace='public'::regnamespace
    AND c.relname IN ('aca_partner_owner_approvals','aca_partner_inactive_registrations',
      'aca_partner_inactive_registrations_registration_id_seq') AND a.grantee=0`);
  assert.equal(publicObjects, 0);
  await assert.rejects(unrelated.query(registrationSql, Array(9).fill(null)), { code: "42501" });
  await assert.rejects(registration.query("SELECT * FROM public.master_tenants"), { code: "42501" });
  t.diagnostic(JSON.stringify({ roles: rows, routines, publicObjects }));
});
