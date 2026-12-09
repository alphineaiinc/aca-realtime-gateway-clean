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
const verifiedRejection = `((receipt->>'status' = 'rejected'
  AND receipt->'terminalRejectionFenced' = 'true'::jsonb AND receipt->'fenceVersion' = '${provider.receiptFenceVersion}'::jsonb
  AND receipt->'tenantId' = to_jsonb(tenant_id) AND receipt->>'operation' = operation
  AND receipt->>'providerBinding' = provider_binding AND receipt->>'requestHash' = request_hash
  AND receipt->>'idempotencyKey' = idempotency_key) IS TRUE)`;
const unresolved = `(receipt IS NULL OR (receipt->>'status' = 'rejected' AND NOT ${verifiedRejection}))`;

function resultFor(row) {
  const { receipt } = row;
  if (!receipt) return uncertain;
  if (receipt.status === "rejected" && (receipt.terminalRejectionFenced !== true ||
      receipt.fenceVersion !== provider.receiptFenceVersion || receipt.tenantId !== row.tenant_id ||
      receipt.operation !== row.operation || receipt.providerBinding !== row.provider_binding ||
      receipt.requestHash !== row.request_hash || receipt.idempotencyKey !== row.idempotency_key)) return uncertain;
  return { status: receipt.status, reviewRequested: row.review_request_id != null };
}

function createSchedulingRecovery({ query, transact, providerOptions = {} }) {
  // A call lock covers each write and wire operation. Busy reconciliation stays unconfirmed.
  const withCall = (tenantId, callSid, work, { tryLock = false } = {}) => transact(async (run, signal) => {
    const key = ["aca-scheduling:" + tenantId + ":" + callSid];
    if (tryLock) {
      const result = await run("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked", key);
      if (result.rows[0]?.locked !== true) return uncertain;
    } else {
      await run("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", key);
    }
    return work(run, signal);
  });

  async function recordReceipt(run, tenantId, row, outcome) {
    if (!outcome.receipt) return uncertain;
    const updated = await run(`UPDATE public.aca_scheduling_transactions
      SET receipt=$3::jsonb,resolved_at=NOW() WHERE tenant_id=$1 AND id=$2 AND receipt IS NULL RETURNING receipt,review_request_id`,
    [tenantId, row.id, JSON.stringify(outcome.receipt)]);
    if (updated.rows[0]) return resultFor({ ...row, ...updated.rows[0] });
    const current = (await run(byId, [tenantId, row.id])).rows[0];
    return current ? resultFor(current) : uncertain;
  }

  async function reconcileRow(tenantId, row) {
    if (row.receipt) return resultFor(row);
    if (!row.dispatch_claimed_at) return uncertain;
    return withCall(tenantId, row.call_sid, async (run, signal) => {
      const current = (await run(byId, [tenantId, row.id])).rows[0];
      if (!current?.dispatch_claimed_at) return uncertain;
      if (current.receipt) return resultFor(current);
      const outcome = await provider.reconcileSchedulingReceipt(tenantId, current, {
        ...providerOptions, readinessQuery: run, dispatchSignal: signal,
      });
      return recordReceipt(run, tenantId, current, outcome);
    }, { tryLock: true });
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
        const pending = await run(byCall + ` AND ${unresolved}`, [tenantId, callSid]);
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
        return { row: inserted.rows[0], first: true };
      });
      if (claim.outcome) return claim.outcome;
      if (!claim.first) {
        if (claim.row.request_hash !== request.requestHash || claim.row.idempotency_key !== request.idempotencyKey) return uncertain;
        return await reconcileRow(tenantId, claim.row);
      }
      // Only the first acknowledged reservation can commit a one-time dispatch claim.
      // A crash after the claim allows lookup, never replay. The provider must fence terminal rejection.
      const marked = await withCall(tenantId, callSid, async run => {
        const grant = await provider.reservePilotGrant(context, request, providerBinding, run, providerOptions);
        if (!grant || (request.quote && request.quote.expiresAt <= Date.now())) return false;
        const result = await run(`UPDATE public.aca_scheduling_transactions SET dispatch_claimed_at=now()
          WHERE tenant_id=$1 AND id=$2 AND receipt IS NULL AND review_request_id IS NULL AND dispatch_claimed_at IS NULL
            AND payload=$3 RETURNING id`, [tenantId, claim.row.id,
          provider.serializeRecoveryContext(claim.row.id, request, providerBinding, grant)]);
        return result.rows.length === 1;
      });
      if (!marked) return uncertain;
      return await withCall(tenantId, callSid, async (run, signal) => {
        const row = (await run(byId, [tenantId, claim.row.id])).rows[0];
        if (!row?.dispatch_claimed_at) return uncertain;
        if (row.receipt) return resultFor(row);
        if (row.review_request_id != null) return uncertain;
        const dispatchPermit = provider.createDispatchPermit(context, request, row.id, run, signal);
        const outcome = await provider.dispatchSchedulingReceipt(context, request, { ...providerOptions, providerBinding, dispatchPermit });
        return recordReceipt(run, tenantId, row, outcome);
      });
    } catch {
      return uncertain;
    }
  }

  async function list(tenantId) {
    requireTenant(tenantId);
    const { rows } = await query(`SELECT id,operation,CASE WHEN ${unresolved} THEN 'unconfirmed' ELSE COALESCE(receipt->>'status','unconfirmed') END AS status,
      review_request_id,created_at,resolved_at FROM public.aca_scheduling_transactions
      WHERE tenant_id=$1 ORDER BY (${unresolved}) DESC, created_at DESC, id LIMIT 100`, [tenantId]);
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
      const outcome = resultFor(current);
      if (outcome.status !== "unconfirmed") return outcome;
      if (current.review_request_id) return { status: "review_requested" };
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
    if (row.review_request_id) {
      const outcome = resultFor(row);
      return outcome.status === "unconfirmed" ? { status: "review_requested" } : outcome;
    }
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
      const blocking = await run(byCall + ` AND NOT ${verifiedRejection} LIMIT 1`,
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
    const cancellation = new AbortController();
    const disconnected = () => cancellation.abort();
    client.once?.("error", disconnected);
    try {
      await run("BEGIN");
      await run("SET LOCAL statement_timeout = '5s'");
      await run("SET LOCAL lock_timeout = '3s'");
      const result = await work(run, cancellation.signal);
      cancellation.signal.throwIfAborted();
      await run("COMMIT");
      committed = true;
      return result;
    } finally {
      // Drop the client on an uncertain SQL outcome so it cannot be reused mid-transaction.
      client.removeListener?.("error", disconnected);
      client.release(!committed);
    }
  },
});

async function hasRecoveryStorage(query) {
  const { rows } = await query(`SELECT to_regclass('public.aca_scheduling_transactions') IS NOT NULL
    AND to_regclass('public.aca_request_outbox') IS NOT NULL
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.aca_scheduling_transactions')
      AND attname='dispatch_claimed_at' AND NOT attisdropped) AS ready`);
  return rows[0]?.ready === true;
}

module.exports = { enabled, createSchedulingRecovery, hasRecoveryStorage, ...runtime };
