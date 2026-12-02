"use strict";
const timestampMs = value => value instanceof Date ? +value : typeof value === 'string' ? Date.parse(value) : NaN;
// Internal reporting: creation cohort, not call counts or live pilot certification.
async function measureTerminalOutcomes(pool, {tenantId, start, end}) {
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0) throw Error('INVALID_TENANT');
  if (!(start instanceof Date) || !(end instanceof Date) || !Number.isFinite(+start) || !Number.isFinite(+end) || +start >= +end || +end - +start > 32*86400000) throw Error('INVALID_PERIOD');
  const {validatedStoredReceipt} = require('../voice/schedulingProvider');
  const ops = {book:'booked', cancel:'cancelled', reschedule:'rescheduled'};
  const counts = Object.fromEntries(Object.keys(ops).map(op=>[op,{success:0,rejected:0,unknown:0}]));
  let rows;
  try {
    // PostgreSQL compares at microsecond precision, before the driver converts timestamps to Date.
    ({rows}=await pool.query(`SELECT id, tenant_id, call_sid, workflow_id, workflow_version,
        operation, idempotency_key, request_hash, provider_binding, payload, receipt, created_at,
        dispatch_claimed_at, resolved_at,
        (created_at <= dispatch_claimed_at AND dispatch_claimed_at <= resolved_at
          AND resolved_at < $3) AS terminal_in_period
      FROM public.aca_scheduling_transactions
      WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3
      ORDER BY id LIMIT 10001`, [tenantId, start, end]));
  } catch(e) { if (['42P01','42703','42501'].includes(e.code)) return null; throw e; }
  if (!Array.isArray(rows) || rows.length>10000) return null;
  const ids=new Set(), keys=new Set();
  for (const row of rows) {
    if (row.tenant_id!==tenantId || !Object.hasOwn(ops,row.operation) || typeof row.id!=='string' || ids.has(row.id) || typeof row.idempotency_key!=='string' || keys.has(row.idempotency_key) || !Number.isFinite(timestampMs(row.created_at)) || timestampMs(row.created_at)<+start || timestampMs(row.created_at)>=+end) return null;
    ids.add(row.id); keys.add(row.idempotency_key);
    const resolved=timestampMs(row.resolved_at), claimed=timestampMs(row.dispatch_claimed_at), created=timestampMs(row.created_at);
    const status=row.receipt && row.terminal_in_period === true && Number.isFinite(resolved) && Number.isFinite(claimed) && created<=claimed && claimed<=resolved && resolved<+end ? validatedStoredReceipt(row).status : 'unconfirmed';
    counts[row.operation][status===ops[row.operation]?'success':status==='rejected'?'rejected':'unknown']++;
  }
  return {basis:'stored_validated_scheduling_receipts',cohort:'created_in_period_resolved_before_end',transactions:rows.length,operations:counts,operationalAcceptance:'hold'};
}
module.exports={measureTerminalOutcomes};
