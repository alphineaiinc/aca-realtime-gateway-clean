"use strict";

const { roles } = require("../qualification.cjs");

const domains = {
  role: ["restricted"],
  database: ["fixture", "other", "managed_postgres", "managed_template"]
    .flatMap(db => ["connect", "create", "temporary"].map(privilege => db + "_" + privilege)),
  schema: ["api_usage", "api_create", "public_usage", "public_create"],
  table: ["select", "insert", "update", "delete", "truncate", "references", "trigger", "maintain"],
  column: ["tenant_id", "confidential"]
    .flatMap(column => ["select", "insert", "update", "references"].map(privilege => column + "_" + privilege)),
  function: ["execute"],
  membership: ["reader_usage", "reader_set", "reader_member", "unexpected", "admin"],
};

const allowed = {
  aca_product_acceptance: ["database.fixture_connect", "schema.api_usage", "function.execute"],
  aca_financial_meter: ["schema.api_usage", "table.insert", "column.tenant_id_insert", "column.confidential_insert"],
  aca_marketplace_resource: ["schema.api_usage", "column.tenant_id_select", "membership.reader_usage", "membership.reader_member"],
};
const common = ["role.restricted", "database.managed_postgres_connect", "database.managed_template_connect"];
const expected = new Map(roles.flatMap(role => Object.entries(domains).flatMap(([domain, checks]) =>
  checks.map(check => {
    const permission = domain + "." + check;
    return [role + ":" + permission, common.includes(permission) || (allowed[role]?.includes(permission) ?? false)];
  }))));

// This is the fixed PostgreSQL jsonb line format from catalog.sql. Checking the whole
// line excludes duplicate keys, unknown fields, ambiguous encodings and embedded output.
const row = /^\{"role": "([a-z_]+)", "check": "([a-z_]+)", "domain": "([a-z_]+)", "effective": (true|false)\}$/;

function summarize(stdout) {
  const report = {
    source: "native_postgresql_fixture",
    expectedChecks: expected.size,
    checked: 0,
    mismatches: null,
    status: "INVALID",
    operationalClearance: false,
  };
  if (typeof stdout !== "string" || Buffer.byteLength(stdout) > 65536 || !stdout.endsWith("\n")) return report;
  const lines = stdout.slice(0, -1).split("\n");
  if (lines.length !== expected.size) return report;
  const seen = new Set();
  let mismatches = 0;
  for (const line of lines) {
    const match = row.exec(line);
    if (!match) return report;
    const [, role, check, domain, effective] = match;
    const key = role + ":" + domain + "." + check;
    if (!expected.has(key) || seen.has(key)) return report;
    seen.add(key);
    if (expected.get(key) !== (effective === "true")) mismatches++;
  }
  return { ...report, checked: seen.size, mismatches, status: mismatches ? "FAIL" : "PASS" };
}
module.exports = { summarize };
