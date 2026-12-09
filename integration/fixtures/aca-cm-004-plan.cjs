"use strict";

const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");

const fixtureDatabase = "aca_cm003_fixture";
const fixtureRole = "aca_cm003_fixture_runner";
const targetKeys = ["projectId", "branchId", "endpointId", "host", "port", "database", "role"];
const utc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const evidenceRef = value => typeof value === "string" && value.trim().length > 0;

function instant(value) {
  if (!utc.test(value)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value.replace(/Z$/, ".000Z") ? parsed : NaN;
}

function validatePlan(plan) {
  const { target, opensAt, expiresAt, runId, sourceCommit, budget } = plan;
  const opens = instant(opensAt);
  const expires = instant(expiresAt);
  if (plan.task !== "ACA-CM-004" || plan.scope !== "isolated_synthetic_scheduling_fixture" ||
      !/^aca-cm004-[a-z0-9-]+$/.test(runId) || !/^[0-9a-f]{40}$/.test(sourceCommit) || !(opens < expires) ||
      !/^[a-z0-9-]+$/.test(target?.projectId) || !/^br-[a-z0-9-]+$/.test(target?.branchId) ||
      !/^ep-[a-z0-9-]+$/.test(target?.endpointId) || typeof target?.host !== "string" || !target.host.startsWith(target.endpointId + ".") ||
      !target.host.endsWith(".neon.tech") || target.host.includes("-pooler.") || target.port !== 5432 ||
      target.database !== fixtureDatabase || target.role !== fixtureRole ||
      budget?.maximumAdditionalCAD !== 0) {
    throw new Error("CM004_QUALIFICATION_PLAN_INVALID");
  }
  return { opens, expires };
}

function readPlan(file) {
  try {
    const bytes = readFileSync(file);
    return { plan: JSON.parse(bytes), digest: createHash("sha256").update(bytes).digest("hex") };
  } catch {
    throw new Error("CM004_PLAN_UNREADABLE");
  }
}

function verifyPlanApproval({ plan, digest }, approval, now = Date.now()) {
  const { opens, expires } = validatePlan(plan);
  if (approval.planSHA256 !== digest || approval.scope !== plan.scope ||
      ["runId", "sourceCommit", "opensAt", "expiresAt"].some(key => approval[key] !== plan[key]) ||
      targetKeys.some(key => approval.target?.[key] !== plan.target[key]) ||
      !(opens <= now && now < expires) || approval.maximumAdditionalCAD !== 0 ||
      ![approval.approvalRef, approval.costEvidenceRef, approval.directRouteEvidenceRef,
        approval.isolationEvidenceRef].every(evidenceRef)) {
    throw new Error("CM004_EXACT_APPROVAL_REQUIRED");
  }
}

if (require.main === module) {
  try {
    const { plan, digest } = readPlan(process.argv[2]);
    validatePlan(plan);
    console.log(JSON.stringify({
      status: "OFFLINE_PLAN_VALID_AUTHORIZATION_NOT_CHECKED",
      runId: plan.runId, sourceCommit: plan.sourceCommit, opensAt: plan.opensAt,
      expiresAt: plan.expiresAt, planSHA256: digest,
    }));
  } catch {
    console.error("CM004_OFFLINE_PLAN_INVALID_OR_UNREADABLE");
    process.exitCode = 1;
  }
}

module.exports = { readPlan, validatePlan, verifyPlanApproval };
