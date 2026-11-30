"use strict";

const { randomUUID } = require("node:crypto");
const { isValidatedRoutingContext } = require("./tenantResolver");
const { enqueueCustomerRequest } = require("./confirmedRequestStore");
const provider = require("./schedulingProvider");

const enabled = () => process.env.ACA_SCHEDULING_RECOVERY_ENABLED === "true";
const uncertain = Object.freeze({ status: "unconfirmed" });
const callPattern = /^CA[0-9a-f]{32}$/i;
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireTenant(tenantId) {
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0) throw new Error("INVALID_RECOVERY_TENANT");
}

const byCall = `SELECT * FROM public.aca_scheduling_transactions WHERE tenant_id=$1 AND call_sid=$2`;
const byOperation = byCall + " AND operation=$3";
const byId = `SELECT * FROM public.aca_scheduling_transactions WHERE tenant_id=$1 AND id=$2`;
function resultFor(row) {
  if (!row.receipt) return uncertain;
  return { status: row.receipt.status, reviewRequested: row.review_request_id != null };
}

function createSchedulingRecovery({ query, transact, providerOptions = {} }) {
  // Serializes reservation and ordinary request/outbox writes for the same call.
  const withCall = (tenantId, callSid, work) => transact(async (run) => {
    await run("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["aca-scheduling:" + tenantId + ":" + callSid]);
    return work(run);
  });

  async function recordReceipt(tenantId, row, outcome) {
    if (!outcome.receipt) return uncertain;
    const updated = await query(`UPDATE public.aca_scheduling_transactions
      SET receipt=$3::jsonb,resolved_at=NOW() WHERE tenant_id=$1 AND id=$2 AND receipt IS NULL RETURNING receipt,review_request_id`,
    [tenantId, row.id, JSON.stringify(outcome.receipt)]);
    if (updated.rows[0]) return resultFor(updated.rows[0]);
    const current = (await query(byId, [tenantId, row.id])).rows[0];
    return current ? resultFor(current) : uncertain;
  }

  async function reconcileRow(tenantId, row) {
    if (row.receipt) return resultFor(row);
    const outcome = await provider.reconcileSchedulingReceipt(tenantId, row, providerOptions);
    return recordReceipt(tenantId, row, outcome);
  }

  async function submit(context, request, { recoveryOnly = false } = {}) {
    try {
      if (!isValidatedRoutingContext(context) || !callPattern.test(context.callSid)) return uncertain;
      const { tenantId, callSid } = context;
      const providerBinding = provider.bindMutation(context, request, providerOptions.env ?? process.env);
      const claim = await withCall(tenantId, callSid, async (run) => {
        const row = (await run(byOperation, [tenantId, callSid, request.operation])).rows[0];
        if (row) return { row };
        if (recoveryOnly) return { outcome: uncertain };
        const pending = await run(byCall + " AND receipt IS NULL", [tenantId, callSid]);
        if (pending.rows.length) return { outcome: uncertain };
        if (!providerBinding) return { outcome: { status: "not_configured" } };
        const grant = await provider.reservePilotGrant(context, request, providerBinding, run, providerOptions);
        if (!grant) return { outcome: { status: "not_configured" } };
        if (request.quote && request.quote.expiresAt <= Date.now()) return { outcome: { status: "expired" } };
        const existing = await run("SELECT id FROM public.aca_customer_requests WHERE tenant_id=$1 AND call_sid=$2",
          [tenantId, callSid]);
        if (existing.rows.length) return { outcome: uncertain };
        const id = randomUUID();
        const payload = provider.serializeRecoveryContext(id, request, providerBinding, grant);
        const inserted = await run(`INSERT INTO public.aca_scheduling_transactions
          (id,tenant_id,call_sid,workflow_id,workflow_version,operation,idempotency_key,request_hash,provider_binding,payload)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [id,tenantId,callSid,context.clusterId,context.workflowVersion,request.operation,
          request.idempotencyKey,request.requestHash,providerBinding,payload]);
        return { row: inserted.rows[0], first: true, managed: grant.managed };
      });
      if (claim.outcome) return claim.outcome;
      if (!claim.first) {
        if (claim.row.request_hash !== request.requestHash || claim.row.idempotency_key !== request.idempotencyKey) return uncertain;
        return await reconcileRow(tenantId, claim.row);
      }
      // The reservation commit must be acknowledged before any provider mutation.
      const pilotDispatchPermit = claim.managed ? provider.createPilotDispatchPermit(context, request, claim.row.id) : undefined;
      const outcome = await provider.dispatchSchedulingReceipt(context, request, { ...providerOptions, providerBinding, pilotDispatchPermit });
      return await recordReceipt(tenantId, claim.row, outcome);
    } catch {
      return uncertain;
    }
  }

  async function list(tenantId) {
    requireTenant(tenantId);
    const { rows } = await query(`SELECT id,operation,COALESCE(receipt->>'status','unconfirmed') AS status,
      review_request_id,created_at,resolved_at FROM public.aca_scheduling_transactions
      WHERE tenant_id=$1 ORDER BY (receipt IS NOT NULL), created_at DESC, id LIMIT 100`, [tenantId]);
    return rows;
  }

  async function reconcile(tenantId, id) {
    requireTenant(tenantId);
    if (!idPattern.test(id)) return null;
    const row = (await query(byId, [tenantId, id])).rows[0];
    return row ? reconcileRow(tenantId, row) : null;
  }

  async function queueReview(tenantId, row) {
    return withCall(tenantId, row.call_sid, async (run) => {
      const current = (await run(byId + " FOR UPDATE", [tenantId, row.id])).rows[0];
      if (!current) return null;
      if (current.review_request_id) return { status: "review_requested" };
      if (current.receipt) return resultFor(current);
      const requestId = await enqueueCustomerRequest({
        tenantId, callSid: current.call_sid, clusterId: current.workflow_id, workflowVersion: current.workflow_version,
      }, "scheduling_recovery_review", {
        transaction_id: current.id,
        provider_reference: current.idempotency_key,
        operation: current.operation,
        instruction: "Verify outcome only. Do not repeat the transaction.",
      }, run);
      await run("UPDATE public.aca_scheduling_transactions SET review_request_id=$3 WHERE tenant_id=$1 AND id=$2",
        [tenantId, current.id, requestId]);
      return { status: "review_requested" };
    });
  }

  async function reviewIfUnconfirmed(tenantId, row) {
    if (row.review_request_id) return { status: "review_requested" };
    const outcome = await reconcileRow(tenantId, row);
    return outcome.status === "unconfirmed" ? queueReview(tenantId, row) : outcome;
  }

  async function escalate(tenantId, id) {
    requireTenant(tenantId);
    if (!idPattern.test(id)) return null;
    const row = (await query(byId, [tenantId, id])).rows[0];
    return row ? reviewIfUnconfirmed(tenantId, row) : null;
  }

  async function escalateCall(context, operation) {
    if (!isValidatedRoutingContext(context) || !callPattern.test(context.callSid)) return null;
    const row = (await query(byOperation, [context.tenantId, context.callSid, operation])).rows[0];
    return row ? reviewIfUnconfirmed(context.tenantId, row) : null;
  }

  async function saveRequest(context, intent, details) {
    if (!isValidatedRoutingContext(context) || !callPattern.test(context.callSid)) throw new Error("INVALID_REQUEST_CONTEXT");
    return withCall(context.tenantId, context.callSid, async (run) => {
      const blocking = await run(byCall + " AND (receipt IS NULL OR receipt->>'status' <> 'rejected') LIMIT 1",
        [context.tenantId, context.callSid]);
      if (blocking.rows.length) throw new Error("SCHEDULING_REVIEW_REQUIRED");
      return enqueueCustomerRequest(context, intent, details, run);
    });
  }

  return { submit, list, reconcile, escalate, escalateCall, saveRequest };
}

function boundedQuery(connection, text, values) {
  return connection.query({ text, values, query_timeout: 5500 });
}

const runtime = createSchedulingRecovery({
  query: (text, values) => boundedQuery(require("../db/pool"), text, values),
  transact: async (work) => {
    const client = await require("../db/pool").connect();
    const run = (text, values) => boundedQuery(client, text, values);
    let committed = false;
    try {
      await run("BEGIN");
      await run("SET LOCAL statement_timeout = '5s'");
      await run("SET LOCAL lock_timeout = '3s'");
      const result = await work(run);
      await run("COMMIT");
      committed = true;
      return result;
    } finally {
      // Drop the client on an uncertain SQL outcome so it cannot be reused mid-transaction.
      client.release(!committed);
    }
  },
});

async function hasRecoveryStorage(query) {
  const { rows } = await query(`SELECT to_regclass('public.aca_scheduling_transactions') IS NOT NULL
    AND to_regclass('public.aca_request_outbox') IS NOT NULL AS ready`);
  return rows[0]?.ready === true;
}

module.exports = { enabled, createSchedulingRecovery, hasRecoveryStorage, ...runtime };
