"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { before, test } = require("node:test");
const { summarize } = require("./evidence.cjs");

const container = "aca-od-004-pg";
const image = "postgres@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7";
const sql = readFileSync(resolve(__dirname, "catalog.sql"), "utf8");

function docker(args, input) {
  return spawnSync("docker", args, { input, encoding: "utf8", timeout: 10000, maxBuffer: 65536 });
}

function psql(input, database = "aca_rb08_fixture") {
  return docker(["exec", "-i", container, "psql", "-XqAt", "--host=/var/run/postgresql",
    "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=sqlstate", "-U", "fixture_owner", "-d", database], input);
}

function output(result) {
  assert.equal(result.status, 0, "local psql exited unsuccessfully");
  assert.equal(result.stderr, "", "local psql emitted diagnostics");
  return result.stdout;
}

function catalog(mutation = "") {
  return output(psql(mutation + "\nBEGIN READ ONLY;\n" + sql + "\nROLLBACK;\n"));
}

function roleQuery(role, statement) {
  return psql(`BEGIN; SET LOCAL ROLE ${role}; ${statement}; ROLLBACK;`);
}

function assertDenied(result) {
  assert.equal(result.status, 3);
  assert.match(result.stderr, /\b42501\b/);
  assert.equal(result.stdout, "");
}

const pass = {
  source: "native_postgresql_fixture", expectedChecks: 312, checked: 312, mismatches: 0,
  status: "PASS", operationalClearance: false,
};
let baseline;
before(() => {
  const inspected = output(docker(["inspect", "--format", "{{.HostConfig.NetworkMode}} {{.Image}}", container])).trim();
  const expectedImage = output(docker(["image", "inspect", "--format", "{{.Id}}", image])).trim();
  assert.equal(inspected, "none " + expectedImage, "expected the cached, network-disabled PostgreSQL fixture");
  assert.match(output(psql("SHOW server_version;")), /^17\.12\b/);
  baseline = catalog();
});

test("native catalog verifies all eight restricted roles and all 312 effective privilege observations", () => {
  assert.deepEqual(summarize(baseline), pass);
});

test("catalog refuses SQL outside the fixture database and outside a read-only transaction", () => {
  for (const result of [
    psql(sql),
    psql("BEGIN READ ONLY;\n" + sql, "aca_rb08_other"),
  ]) {
    assert.equal(result.status, 3);
    assert.match(result.stderr, /\bP0001\b/);
    assert.equal(result.stdout, "");
  }
});

test("actual inherited column SELECT is row fenced and cannot read the confidential column", () => {
  assert.equal(output(roleQuery("aca_marketplace_resource",
    "SELECT tenant_id FROM fixture_api.records ORDER BY tenant_id")), "7\n");
  assertDenied(roleQuery("aca_marketplace_resource", "SELECT confidential FROM fixture_api.records"));
  assertDenied(roleQuery("aca_marketplace_resource", "SELECT * FROM fixture_api.records"));
});

test("actual function EXECUTE is restricted and reader membership cannot be assumed", () => {
  assert.equal(output(roleQuery("aca_product_acceptance", "SELECT fixture_api.health()")), "1\n");
  assertDenied(roleQuery("aca_marketplace_resource", "SELECT fixture_api.health()"));
  // SET ROLE is checked against session_user. Use a restricted session to test it.
  assertDenied(psql("SET SESSION AUTHORIZATION aca_marketplace_resource; SET ROLE fixture_reader;"));
});

test("actual metering INSERT is row fenced and unapproved mutation and creation are denied", () => {
  const insert = "INSERT INTO fixture_api.records VALUES";
  assert.equal(output(roleQuery("aca_financial_meter", insert + " (7, 'synthetic')")), "");
  assertDenied(roleQuery("aca_financial_meter", insert + " (8, 'synthetic')"));
  assertDenied(roleQuery("aca_financial_meter", "DELETE FROM fixture_api.records"));
  assertDenied(roleQuery("aca_financial_meter", "CREATE TABLE fixture_api.forbidden (id int)"));
});

const drift = [
  ["unapproved database grants", 2,
    "GRANT CONNECT, TEMPORARY ON DATABASE aca_rb08_other TO aca_product_runtime",
    "REVOKE CONNECT, TEMPORARY ON DATABASE aca_rb08_other FROM aca_product_runtime"],
  ["unapproved schema creation", 1,
    "GRANT CREATE ON SCHEMA fixture_api TO aca_financial_meter",
    "REVOKE CREATE ON SCHEMA fixture_api FROM aca_financial_meter"],
  ["unapproved whole-table read and its column implications", 2,
    "GRANT SELECT ON fixture_api.records TO aca_marketplace_resource",
    "REVOKE SELECT ON fixture_api.records FROM aca_marketplace_resource"],
  ["unapproved confidential column read", 1,
    "GRANT SELECT (confidential) ON fixture_api.records TO fixture_reader",
    "REVOKE SELECT (confidential) ON fixture_api.records FROM fixture_reader"],
  ["unapproved PUBLIC function EXECUTE", 7,
    "GRANT EXECUTE ON FUNCTION fixture_api.health() TO PUBLIC",
    "REVOKE EXECUTE ON FUNCTION fixture_api.health() FROM PUBLIC"],
  ["NOLOGIN role attribute drift", 1,
    "ALTER ROLE aca_product_runtime LOGIN",
    "ALTER ROLE aca_product_runtime NOLOGIN"],
  ["change in assumable role membership", 1,
    "GRANT fixture_reader TO aca_marketplace_resource WITH SET TRUE",
    "GRANT fixture_reader TO aca_marketplace_resource WITH SET FALSE"],
  ["unexpected transitive role membership", 1,
    "CREATE ROLE fixture_transitive; GRANT fixture_transitive TO fixture_reader",
    "DROP ROLE fixture_transitive"],
  ["unapproved membership ADMIN", 1,
    "GRANT fixture_reader TO aca_marketplace_resource WITH ADMIN TRUE",
    "REVOKE ADMIN OPTION FOR fixture_reader FROM aca_marketplace_resource"],
];

for (const [name, mismatches, mutation, reset] of drift) {
  test("catalog identifies " + name, () => {
    try {
      assert.deepEqual(summarize(catalog(mutation + ";")), { ...pass, status: "FAIL", mismatches });
    } finally {
      output(psql(reset + ";"));
    }
  });
}

test("sanitizer rejects truncated, duplicate, unknown, malformed and extraneous native output", () => {
  const [first, second] = baseline.split("\n");
  const canary = "synthetic-canary";
  for (const payload of [
    baseline.slice(first.length + 1),
    baseline.replace(second, first),
    baseline.replace('"aca_financial_closer"', '"unknown_role"'),
    baseline.replace('"effective": false', '"effective": false, "effective": true'),
    baseline.replace('"effective": false', '"effective": "false"'),
    baseline.replace('"effective": false', '"effective": false, "note": "' + canary + '"'),
    baseline + "unexpected\n",
    baseline + " ".repeat(65536),
  ]) {
    const report = summarize(payload);
    assert.deepEqual(report, { ...pass, checked: 0, mismatches: null, status: "INVALID" });
    assert.ok(!JSON.stringify(report).includes(canary));
  }
});

test("final native report is unchanged after privilege probes and contains only aggregate evidence", () => {
  const report = summarize(catalog());
  assert.deepEqual(report, pass);
  console.log(JSON.stringify(report));
});
