"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { validatePlan, verifyPlanApproval } = require("./fixtures/aca-cm-004-plan.cjs");
const { configuredHostedFixture, verifyHostedFixture } = require("./fixtures/aca-cm-003-target.cjs");

const window = { opensAt: "2026-12-10T16:00:00Z", expiresAt: "2026-12-10T16:15:00Z" };
const identity = { scope: "isolated_synthetic_scheduling_fixture", sourceCommit: "a".repeat(40),
  runId: "aca-cm004-offline-fixture", ...window,
  target: { projectId: "test-project-1", branchId: "br-example", endpointId: "ep-example",
    host: "ep-example.c-1.us-east-1.aws.neon.tech", port: 5432, database: "aca_cm003_fixture", role: "aca_cm003_fixture_runner" } };
const plan = { task: "ACA-CM-004", ...identity, budget: { maximumAdditionalCAD: 0 } };
const digest = "a".repeat(64);
const approved = { ...identity, approvalRef: "fixture-owner-authority", planSHA256: digest, maximumAdditionalCAD: 0,
  costEvidenceRef: "fixture-cost", directRouteEvidenceRef: "fixture-route", isolationEvidenceRef: "fixture-isolation" };
const start = Date.parse(window.opensAt);

test("CM004 approval binds plan bytes, source, window and exact staged estate", () => {
  validatePlan(plan);
  verifyPlanApproval({ plan, digest }, approved, start);
  for (const change of [
    { planSHA256: "b".repeat(64) },
    { sourceCommit: "b".repeat(40) },
    { runId: "aca-cm004-another-run" },
    { expiresAt: "2026-12-10T16:16:00Z" },
    { target: { ...approved.target, branchId: "br-other" } },
    { target: { ...approved.target, endpointId: "ep-other" } },
    { target: { ...approved.target, projectId: "other-project" } },
  ]) {
    assert.throws(() => verifyPlanApproval({ plan, digest }, { ...approved, ...change }, start), /EXACT_APPROVAL_REQUIRED/);
  }
  assert.throws(() => verifyPlanApproval({ plan, digest }, approved, start - 1), /EXACT_APPROVAL_REQUIRED/);
  assert.throws(() => verifyPlanApproval({ plan, digest }, approved, Date.parse(window.expiresAt)), /EXACT_APPROVAL_REQUIRED/);
  assert.throws(() => validatePlan({ ...plan, target: { ...plan.target, database: "aca_main" } }), /PLAN_INVALID/);
  assert.throws(() => validatePlan({ ...plan, target: { ...plan.target, host: "ep-example-pooler.neon.tech" } }), /PLAN_INVALID/);
});

test("CM004 requires budget, approved TCP route, isolation proof and private plan custody", () => {
  for (const key of ["costEvidenceRef", "directRouteEvidenceRef", "isolationEvidenceRef"]) {
    assert.throws(() => verifyPlanApproval({ plan, digest }, { ...approved, [key]: "" }, start), /EXACT_APPROVAL_REQUIRED/);
  }
  assert.throws(() => verifyPlanApproval({ plan, digest }, { ...approved, maximumAdditionalCAD: 1 }, start), /EXACT_APPROVAL_REQUIRED/);
  assert.throws(() => configuredHostedFixture({
    ACA_CM003_HOSTED_APPROVAL_FILE: "unread-approved.json",
    ACA_CM003_FIXTURE_DATABASE_URL: "unread-synthetic-dsn",
  }), /CUSTODY_REQUIRED/);
  assert.equal(configuredHostedFixture({}), null);
});

test("CM004 privilege preflight stops before marker lookup when role isolation is unproven", async () => {
  const observed = { db: identity.target.database, role: identity.target.role,
    session_matches: true, tls: true, empty: true, scoped_role: true, read_only_marker: true };
  let statements = [];
  const client = (metadata, runId = plan.runId) => ({ query: async sql => {
    statements.push(sql);
    return { rows: [sql.includes("SELECT run_id") ? { run_id: runId } : metadata] };
  }});
  for (const key of ["scoped_role", "read_only_marker"]) {
    statements = [];
    await assert.rejects(verifyHostedFixture(client({ ...observed, [key]: false }), plan), /ROLE_ISOLATION_REQUIRED/);
    assert.equal(statements.length, 1);
    assert.match(statements[0], /d\.datallowconn.*d\.datname <> current_database\(\)/);
    assert.match(statements[0], /has_database_privilege\(current_user, d.oid, 'CONNECT'\)/);
    assert.match(statements[0], /'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER'/);
  }
  await assert.rejects(verifyHostedFixture(client(observed, "other-run"), plan), /SCOPE_MISMATCH/);
  await verifyHostedFixture(client(observed), plan);
});
