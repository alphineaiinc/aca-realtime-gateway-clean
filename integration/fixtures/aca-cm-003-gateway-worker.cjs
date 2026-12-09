"use strict";

const { Pool } = require("pg");
const tls = require("node:tls");
const { createTenantResolver } = require("../../src/voice/tenantResolver");
const { createSchedulingRecovery } = require("../../src/voice/schedulingRecovery");
const { prepareSchedulingRequest } = require("../../src/voice/schedulingProvider");

let pool;
let fixture;

async function execute(action, data) {
  if (action === "start") {
    fixture = data;
    tls.setDefaultCACertificates([...tls.getCACertificates("default"), data.certificate]);
    pool = new Pool(data.connection);
    const { rows } = await pool.query("SELECT pg_backend_pid() AS backend");
    return { worker: process.pid, backend: rows[0].backend };
  }
  const expires = Date.parse(fixture.expiresAt);
  if (Date.now() >= expires) throw new Error("FIXTURE_WINDOW_CLOSED");
  let transactions = 0;
  const recovery = createSchedulingRecovery({
    query: pool.query.bind(pool),
    transact: async work => {
      if (Date.now() >= expires) throw new Error("FIXTURE_WINDOW_CLOSED");
      const client = await pool.connect();
      const number = ++transactions;
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '5s'");
        const result = await work(client.query.bind(client));
        if (data.failBeforeCommit === number) throw new Error("FIXTURE_COMMIT_UNACKNOWLEDGED");
        if (Date.now() >= expires) throw new Error("FIXTURE_WINDOW_CLOSED");
        await client.query("COMMIT");
        if (data.failAfterCommit === number) throw new Error("FIXTURE_COMMIT_UNACKNOWLEDGED");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    providerOptions: {
      env: { ACA_SCHEDULING_PROVIDER_ENDPOINTS: JSON.stringify({ [fixture.tenant]: data.endpoint }) },
      fetchImpl(url, options) {
        if (Date.now() >= expires || !fixture.endpoints.includes(url.href)) throw new Error("FIXTURE_PROVIDER_SCOPE");
        return fetch(url, { ...options, headers: { ...options.headers, authorization: "Bearer " + fixture.token } });
      },
    },
  });
  if (action === "reconcile") return recovery.reconcile(fixture.tenant, data.id);
  if (action !== "submit") throw new Error("UNKNOWN_FIXTURE_ACTION");
  const resolve = createTenantResolver({ query: async sql => ({
    rows: sql.includes("tenant_phone_numbers") ? [{ tenant_id: fixture.tenant, is_active: true }] : [{
      workflow_id: fixture.schema.cluster_id, workflow_version: 1, is_active: true, definition_active: true, schema_json: fixture.schema,
    }],
  }) });
  const context = await resolve({ calledNumber: "+14165550107", callSid: data.callSid });
  const request = prepareSchedulingRequest(context, "cancel", { reference: "fixture-reference" });
  const outcome = await recovery.submit(context, request, { recoveryOnly: data.recoveryOnly });
  return { outcome, request };
}

process.on("message", async ({ action, data }) => {
  try {
    const result = await execute(action, data);
    process.send({ result });
  } catch {
    process.send({ error: "GATEWAY_FIXTURE_OPERATION_FAILED" });
  }
});
