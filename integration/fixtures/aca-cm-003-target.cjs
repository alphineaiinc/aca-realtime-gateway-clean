"use strict";

const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { readPlan, verifyPlanApproval } = require("./aca-cm-004-plan.cjs");

const database = "aca_cm003_fixture";
const role = "aca_cm003_fixture_runner";

function hostedFixture(input, dsn, revision, now = Date.now()) {
  const { target, sourceCommit, approvalRef, opensAt, expiresAt, runId } = input;
  const opens = Date.parse(opensAt);
  const expiry = Date.parse(expiresAt);
  if (!approvalRef || !/^[a-z0-9-]{8,80}$/.test(runId) || sourceCommit !== revision ||
      !Number.isFinite(opens) || !Number.isFinite(expiry) || now < opens || now >= expiry ||
      target?.database !== database || target?.role !== role ||
      input.scope !== "isolated_synthetic_scheduling_fixture") throw new Error("HOSTED_FIXTURE_APPROVAL_REQUIRED");

  let parsed, user, password;
  try {
    parsed = new URL(dsn);
    user = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
  } catch {
    throw new Error("HOSTED_FIXTURE_TARGET_MISMATCH");
  }
  if (parsed.protocol !== "postgresql:" || parsed.hostname !== target.host || Number(parsed.port || 5432) !== target.port ||
      user !== role || !password || parsed.pathname !== "/" + database || parsed.hash ||
      parsed.searchParams.size !== 1 || parsed.searchParams.get("sslmode") !== "verify-full") {
    throw new Error("HOSTED_FIXTURE_TARGET_MISMATCH");
  }
  return {
    connection: {
      host: parsed.hostname, port: target.port, user: role, password,
      database, ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 5000,
    },
    runId, expiresAt,
  };
}

function configuredHostedFixture(environment = process.env) {
  const approvalPath = environment.ACA_CM003_HOSTED_APPROVAL_FILE;
  const planPath = environment.ACA_CM004_HOSTED_PLAN_FILE;
  const dsn = environment.ACA_CM003_FIXTURE_DATABASE_URL;
  if (!approvalPath && !planPath && !dsn) return null;
  if (!approvalPath || !planPath || !dsn) throw new Error("HOSTED_FIXTURE_CUSTODY_REQUIRED");
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim()) {
    throw new Error("HOSTED_FIXTURE_CHECKOUT_CHANGED");
  }
  let approval;
  try {
    approval = JSON.parse(readFileSync(approvalPath, "utf8"));
  } catch {
    throw new Error("HOSTED_FIXTURE_APPROVAL_UNREADABLE");
  }
  verifyPlanApproval(readPlan(planPath), approval);
  return hostedFixture(approval, dsn, revision);
}

async function verifyHostedFixture(client, fixture) {
  const { rows: [identity] } = await client.query(`SELECT current_database() AS db, current_user AS role,
    session_user = current_user AS session_matches,
    COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS tls,
    to_regclass('public.master_tenants') IS NULL AS empty,
    (r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid)
      AND NOT EXISTS (SELECT FROM pg_database d WHERE d.datallowconn AND d.datname <> current_database()
        AND has_database_privilege(current_user, d.oid, 'CONNECT'))
      AND NOT has_database_privilege(current_user, current_database(), 'CREATE,TEMPORARY')
      AND (SELECT nspowner FROM pg_namespace WHERE nspname = 'public') <> r.oid
      AND has_schema_privilege(current_user, 'public', 'USAGE')
      AND has_schema_privilege(current_user, 'public', 'CREATE')) AS scoped_role,
    (has_table_privilege(current_user, to_regclass('public.aca_cm003_fixture_scope'), 'SELECT')
      AND NOT has_table_privilege(current_user, to_regclass('public.aca_cm003_fixture_scope'), 'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')) AS read_only_marker
    FROM pg_roles r WHERE r.rolname = current_user`);
  if (identity?.db !== database || identity.role !== role || !identity.session_matches || !identity.tls || !identity.empty) {
    throw new Error("HOSTED_FIXTURE_DATABASE_IDENTITY_MISMATCH");
  }
  if (identity.scoped_role !== true || identity.read_only_marker !== true) {
    throw new Error("HOSTED_FIXTURE_ROLE_ISOLATION_REQUIRED");
  }
  const { rows } = await client.query("SELECT run_id FROM public.aca_cm003_fixture_scope");
  if (rows.length !== 1 || rows[0].run_id !== fixture.runId) throw new Error("HOSTED_FIXTURE_SCOPE_MISMATCH");
}

module.exports = { hostedFixture, configuredHostedFixture, verifyHostedFixture };
