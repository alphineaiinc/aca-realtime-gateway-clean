"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { mutationKey, receiptFenceVersion, validateReceipt } = require("./schedulingProvider");

const digest = /^[0-9a-f]{64}$/;
const callSid = /^CA[0-9a-f]{32}$/i;
const operations = new Set(["book", "cancel", "reschedule"]);
const reconciliationFields = ["tenantId", "operation", "mutationOperation", "requestHash", "idempotencyKey", "fenceVersion", "providerBinding"];
const lookup = `SELECT operation, request_hash, receipt FROM public.aca_provider_scheduling_receipts
  WHERE tenant_id=$1 AND provider_binding=$2 AND idempotency_key=$3`;

function matchedReceipt(row, operation, requestHash) {
  return row?.operation === operation && row.request_hash === requestHash ? row.receipt : null;
}

// The caller supplies an authenticated tenant and the configured endpoint binding.
// applyMutation must use only the supplied transaction for its scheduling changes.
function createSchedulingProviderFence({ query, transact, providerBinding, applyMutation }) {
  if (!digest.test(providerBinding)) throw new Error("INVALID_PROVIDER_BINDING");

  return async function handle(authenticatedTenantId, request, idempotencyHeader) {
    if (!Number.isSafeInteger(authenticatedTenantId) || authenticatedTenantId <= 0 ||
        request?.tenantId !== authenticatedTenantId || request.providerBinding !== providerBinding ||
        request.fenceVersion !== receiptFenceVersion || request.idempotencyKey !== idempotencyHeader ||
        !digest.test(request.idempotencyKey) || !digest.test(request.requestHash)) return null;

    const reconcile = request.operation === "reconcile";
    const operation = reconcile ? request.mutationOperation : request.operation;
    if (!operations.has(operation)) return null;
    const identity = [authenticatedTenantId, providerBinding, request.idempotencyKey];
    if (reconcile) {
      if (Object.keys(request).length !== reconciliationFields.length ||
          !reconciliationFields.every(field => Object.hasOwn(request, field))) return null;
      const { rows } = await query(lookup, identity);
      return matchedReceipt(rows[0], operation, request.requestHash);
    }

    const { fenceVersion, providerBinding: endpoint, idempotencyKey, requestHash, ...payload } = request;
    if (!callSid.test(payload.callSid) || mutationKey(authenticatedTenantId, payload.callSid, operation) !== idempotencyKey ||
        createHash("sha256").update(JSON.stringify(payload)).digest("hex") !== requestHash) return null;

    return transact(async run => {
      await run("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["aca-provider-fence:" + JSON.stringify(identity)]);
      const { rows } = await run(lookup, identity);
      if (rows[0]) return matchedReceipt(rows[0], operation, requestHash);

      await run("SAVEPOINT aca_provider_mutation");
      const outcome = await applyMutation(run, payload);
      const candidate = { ...outcome, tenantId: authenticatedTenantId, operation, requestHash, idempotencyKey,
        receiptId: randomUUID(), fenceVersion, providerBinding: endpoint, terminalRejectionFenced: outcome?.status === "rejected" };
      const { receipt } = validateReceipt(request, candidate, providerBinding);
      if (!receipt) throw new Error("INVALID_PROVIDER_MUTATION_OUTCOME");
      if (receipt.status === "rejected") await run("ROLLBACK TO SAVEPOINT aca_provider_mutation");
      await run("RELEASE SAVEPOINT aca_provider_mutation");
      await run(`INSERT INTO public.aca_provider_scheduling_receipts
        (tenant_id, provider_binding, idempotency_key, operation, request_hash, receipt)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb)`, [...identity, operation, requestHash, JSON.stringify(receipt)]);
      return receipt;
    });
  };
}

module.exports = { createSchedulingProviderFence };
