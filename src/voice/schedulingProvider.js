"use strict";

const { createHash } = require("node:crypto");
const { isValidatedRoutingContext } = require("./tenantResolver");

const { resolveSchedule, scheduleTimeZone } = require("./scheduleTimePolicy");

const hash = (value) => createHash("sha256").update(value).digest("hex");
const verifiedQuotes = new WeakSet();
const currencies = new Set(Intl.supportedValuesOf("currency"));
const outcomes = {
  availability: ["available", "unavailable"],
  cancel: ["cancelled", "rejected"],
  reschedule: ["rescheduled", "rejected"],
  quote: ["available", "unavailable"],
  book: ["booked", "rejected"],
};

function isPrice(amount, currency) {
  return typeof amount === "string" && /^(0|[1-9]\d{0,11})(\.\d{1,4})?$/.test(amount) &&
    currencies.has(currency);
}

function isIdentifier(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function readQuote(receipt) {
  const { quoteId, amount, currency, expiresAt, requestHash } = receipt;
  if (!isIdentifier(quoteId) || !isPrice(amount, currency) || !Number.isSafeInteger(expiresAt) ||
      expiresAt <= 0) throw new Error("INVALID_SCHEDULING_QUOTE");
  return Object.freeze({ quoteId, amount, currency, expiresAt, requestHash });
}

// Commit to the exact details without copying caller slots into the recovery journal.
function mutationDigest(request, detailsHash) {
  const { schedule, quote } = request;
  return hash(JSON.stringify([
    2, request.tenantId, request.callSid, request.operation, request.intent,
    request.workflowId, request.workflowVersion, detailsHash, request.referenceSlot ?? null,
    schedule ? [schedule.instant, schedule.timeZone] : null,
    quote ? [quote.quoteId, quote.amount, quote.currency, quote.expiresAt, quote.requestHash] : null,
  ]));
}

function hasScheduleEvidence(schedule) {
  if (typeof schedule?.instant !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(schedule.instant) ||
      !Number.isFinite(Date.parse(schedule.instant))) return false;
  return new Date(schedule.instant).toISOString() === schedule.instant && !!scheduleTimeZone(schedule.timeZone);
}

function prepareSchedulingRequest(context, intentName, slots, quote = null) {
  if (!isValidatedRoutingContext(context)) throw new Error("UNVERIFIED_ROUTING_CONTEXT");
  const intent = context.schema.intents.find((entry) => entry.intent === intentName);
  const configuredOperation = intent?.scheduling?.operation;
  if (!Object.hasOwn(outcomes, configuredOperation) && configuredOperation !== "handoff") {
    throw new Error("SCHEDULING_NOT_CONFIGURED");
  }
  if (quote && configuredOperation !== "book") throw new Error("BOOKING_NOT_CONFIGURED");
  const operation = configuredOperation === "book" && !quote ? "quote" : configuredOperation;

  const details = {};
  for (const key of intent.required_slots) {
    const value = slots?.[key];
    if (!(typeof value === "string" && value.trim() && value.length <= 256) &&
        !(typeof value === "number" && Number.isFinite(value))) {
      throw new Error("INCOMPLETE_SCHEDULING_DETAILS");
    }
    if (/^(timezone|time_zone)$/i.test(key)) throw new Error("UNTRUSTED_SCHEDULING_ZONE_SLOT");
    details[key] = value;
  }
  const target = {
    tenantId: context.tenantId,
    callSid: context.callSid,
    operation,
    intent: intentName,
    workflowId: context.clusterId,
    workflowVersion: context.workflowVersion,
  };
  const payload = { ...target, details };
  const dates = intent.required_slots.filter(key => context.schema.slot_definitions[key].type === "date");
  const times = intent.required_slots.filter(key => context.schema.slot_definitions[key].type === "time");
  if (!["cancel", "handoff"].includes(operation) && (dates.length || times.length)) {
    const timeZone = context.schema.scheduling?.timeZone;
    if (!timeZone) throw new Error("SCHEDULING_TIME_ZONE_UNAVAILABLE");
    const schedule = dates.length === 1 && times.length === 1 && resolveSchedule({
      date: details[dates[0]], time: details[times[0]], timeZone,
    });
    if (!schedule) throw new Error("SCHEDULING_LOCAL_TIME_UNRESOLVED");
    payload.schedule = schedule;
  }
  if (operation === "cancel" || operation === "reschedule") {
    payload.referenceSlot = intent.scheduling.reference_slot;
  }
  if (operation === "book") {
    if (!verifiedQuotes.has(quote)) throw new Error("UNVERIFIED_SCHEDULING_QUOTE");
    payload.quote = quote;
    const quotedHash = hash(JSON.stringify({ ...payload, operation: "quote", quote: undefined }));
    if (payload.quote.requestHash !== quotedHash) throw new Error("QUOTE_REQUEST_MISMATCH");
  }
  const isMutation = mutations.has(operation);
  if (isMutation) payload.requestDigestVersion = 2;
  const requestHash = isMutation ? mutationDigest(payload, hash(JSON.stringify(details))) : hash(JSON.stringify(payload));
  // Mutations keep the same key even when details change. The provider must reject
  // a different request hash for an existing key, including after a restart.
  const idempotencyKey = ["availability", "quote", "handoff"].includes(operation) ? requestHash :
    hash(JSON.stringify([target.tenantId, target.callSid, operation]));
  return Object.freeze({ ...payload, details: Object.freeze(details), requestHash, idempotencyKey });
}

async function readReceipt(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > 4096) throw new Error("RECEIPT_TOO_LARGE");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

const unconfirmed = Object.freeze({ status: "unconfirmed" });
const mutations = new Set(["book", "cancel", "reschedule"]);

function configuredEndpoint(tenantId, env) {
  try {
    const endpoints = JSON.parse(env.ACA_SCHEDULING_PROVIDER_ENDPOINTS || "{}");
    if (!endpoints || typeof endpoints !== "object" || Array.isArray(endpoints) ||
        !Object.hasOwn(endpoints, tenantId) || typeof endpoints[tenantId] !== "string") return null;
    const endpoint = new URL(endpoints[tenantId]);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return null;
    return endpoint;
  } catch {
    return null;
  }
}

function describeSchedulingEndpoint(tenantId, env) {
  const endpoint = configuredEndpoint(tenantId, env);
  return endpoint ? hash(endpoint.href) : null;
}

function schedulingRequirements(schema) {
  const configured = schema.intents.map(intent => intent.scheduling?.operation);
  const operations = new Set(configured.filter(operation => Object.hasOwn(outcomes, operation)));
  if (operations.has("book")) operations.add("quote");
  return { operations: [...operations].sort(), durableRecovery: configured.some(operation => mutations.has(operation)) };
}

function readinessQuery(options) {
  return options.readinessQuery ?? ((text, values) => require("../db/pool").query({ text, values, query_timeout: 4000 }));
}

async function reservePilotGrant(context, request, binding, query, options) {
  const env = options.env ?? process.env;
  const readiness = require("../security/pilotReadiness");
  const storage = await readiness.pilotPersistence(query);
  if (storage.has_revisions) await readiness.lockTenant(query, context.tenantId);
  return readiness.connectionGrant(context.tenantId, request, binding, env, query, context.schema, storage);
}

function serializeRecoveryContext(id, request, providerBinding, grant) {
  const quote = request.quote;
  return JSON.stringify({
    receiptContextVersion: 2, id, tenantId: request.tenantId, callSid: request.callSid,
    workflowId: request.workflowId, workflowVersion: request.workflowVersion,
    intent: request.intent, detailsHash: hash(JSON.stringify(request.details)),
    ...(request.referenceSlot ? { referenceSlot: request.referenceSlot } : {}),
    ...(request.schedule ? { schedule: request.schedule } : {}),
    operation: request.operation, requestHash: request.requestHash, idempotencyKey: request.idempotencyKey,
    providerBinding,
    ...(grant.managed ? { revision: grant.revision, verificationDigest: grant.verificationDigest } : {}),
    ...(quote ? { quote } : {}),
  });
}

const dispatchPermits = new WeakMap();
function createDispatchPermit(context, request, id, query, signal) {
  const permit = {};
  dispatchPermits.set(permit, { context, request, id, query, signal });
  return permit;
}

async function verifyDispatchClaim(query, context, request, grant, binding, held) {
  if (held?.context !== context || held?.request !== request) return false;
  const { rows } = await query(`SELECT payload FROM public.aca_scheduling_transactions
    WHERE tenant_id=$1 AND id=$2 AND call_sid=$3 AND operation=$4 AND request_hash=$5 AND idempotency_key=$6
      AND provider_binding=$7 AND receipt IS NULL AND dispatch_claimed_at IS NOT NULL`,
  [context.tenantId, held.id, context.callSid, request.operation, request.requestHash, request.idempotencyKey, binding]);
  return rows[0]?.payload === serializeRecoveryContext(held.id, request, binding, grant);
}

function matchesContext(context, request) {
  return isValidatedRoutingContext(context) && request && Object.hasOwn(outcomes, request.operation) &&
    JSON.stringify(request) === JSON.stringify(prepareSchedulingRequest(context, request.intent, request.details, request.quote));
}

function bindMutation(context, request, env) {
  if (!mutations.has(request?.operation) || !matchesContext(context, request)) throw new Error("INVALID_MUTATION");
  return describeSchedulingEndpoint(context.tenantId, env);
}

async function postReceipt(endpoint, request, { fetchImpl = globalThis.fetch, timeoutMs = 4000, dispatchSignal }) {
  const timeout = AbortSignal.timeout(Math.min(timeoutMs, 4000));
  const signal = dispatchSignal ? AbortSignal.any([dispatchSignal, timeout]) : timeout;
  signal.throwIfAborted();
  return require("./boundedVoiceStage").runVoiceStage(signal, async () => {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "content-type": "application/json", "idempotency-key": request.idempotencyKey },
      body: JSON.stringify(request),
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    return readReceipt(response.body);
  });
}

function validateReceipt(request, receipt) {
  if (receipt?.tenantId !== request.tenantId || receipt.operation !== request.operation ||
      receipt.idempotencyKey !== request.idempotencyKey || receipt.requestHash !== request.requestHash ||
      typeof receipt.receiptId !== "string" || !receipt.receiptId.trim() ||
      !outcomes[request.operation].includes(receipt.status)) return unconfirmed;
  if (request.operation === "quote" && receipt.status === "available") {
    const quote = readQuote(receipt);
    if (quote.expiresAt <= Date.now()) return unconfirmed;
    verifiedQuotes.add(quote);
    return { status: receipt.status, quote };
  }
  if (!mutations.has(request.operation)) return { status: receipt.status };

  const { tenantId, operation, idempotencyKey, requestHash, receiptId, status } = receipt;
  const terminal = { tenantId, operation, idempotencyKey, requestHash, receiptId, status };
  if (status !== "rejected") {
    if (request.legacyDateUnverified) return unconfirmed;
    if (request.schedule) {
      if (!hasScheduleEvidence(request.schedule) || receipt.schedule?.instant !== request.schedule.instant ||
          receipt.schedule.timeZone !== request.schedule.timeZone) return unconfirmed;
      terminal.schedule = { instant: request.schedule.instant, timeZone: request.schedule.timeZone };
    }
  }
  if (operation === "book") {
    if (receipt.quoteId !== request.quote.quoteId) return unconfirmed;
    terminal.quoteId = receipt.quoteId;
    if (status === "booked") {
      const { amount, currency, bookingId } = receipt;
      if (amount !== request.quote.amount || currency !== request.quote.currency || !isIdentifier(bookingId)) {
        return unconfirmed;
      }
      Object.assign(terminal, { amount, currency, bookingId });
    }
  }
  return { status, receipt: terminal };
}

async function dispatchSchedulingReceipt(context, request, options = {}) {
  try {
    if (!matchesContext(context, request)) return unconfirmed;
    const endpoint = configuredEndpoint(context.tenantId, options.env ?? process.env);
    if (!endpoint || (options.providerBinding && options.providerBinding !== hash(endpoint.href))) {
      return { status: "not_configured" };
    }
    const env = options.env ?? process.env;
    const readiness = require("../security/pilotReadiness");
    const permit = options.dispatchPermit;
    const held = dispatchPermits.get(permit);
    dispatchPermits.delete(permit);
    if (mutations.has(request.operation) && !held) return { status: "not_configured" };
    if (permit && (held?.context !== context || held?.request !== request)) return unconfirmed;
    const binding = hash(endpoint.href);
    const send = async (query, dispatchSignal, storage) => {
      const grant = await readiness.connectionGrant(context.tenantId, request, binding, env, query, context.schema, storage);
      if (!grant || (mutations.has(request.operation) &&
          !await verifyDispatchClaim(query, context, request, grant, binding, held))) {
        return { status: "not_configured" };
      }
      const currentEndpoint = configuredEndpoint(context.tenantId, env);
      if (!currentEndpoint || hash(currentEndpoint.href) !== binding ||
          (request.quote && request.quote.expiresAt <= Date.now())) return unconfirmed;
      return validateReceipt(request, await postReceipt(endpoint, request, { ...options, dispatchSignal }));
    };
    if (held) {
      const storage = await readiness.pilotPersistence(held.query);
      if (storage.has_revisions) await readiness.lockTenant(held.query, context.tenantId);
      return await send(held.query, held.signal, storage);
    }
    const query = readinessQuery(options);
    const storage = await readiness.pilotPersistence(query);
    if (!storage.has_revisions) return await send(query, undefined, storage);
    const pool = options.readinessPool ?? require("../db/pool");
    return await readiness.withTenant(pool, context.tenantId, async (locked, signal) =>
      send(locked, signal, await readiness.pilotPersistence(locked)));
  } catch {
    return unconfirmed;
  }
}

function readRecoveryContext(tenantId, row) {
  const request = JSON.parse(row.payload);
  if (request.tenantId !== tenantId || row.tenant_id !== tenantId || request.callSid !== row.call_sid ||
      request.operation !== row.operation || !mutations.has(request.operation) ||
      request.requestHash !== row.request_hash || request.idempotencyKey !== row.idempotency_key ||
      hash(JSON.stringify([tenantId, request.callSid, request.operation])) !== request.idempotencyKey ||
      request.workflowId !== row.workflow_id || request.workflowVersion !== row.workflow_version) return null;

  if (request.receiptContextVersion === 1 || request.receiptContextVersion === 2) {
    if (request.id !== row.id || request.providerBinding !== row.provider_binding) return null;
    if (request.receiptContextVersion === 2) {
      if (!/^[0-9a-f]{64}$/.test(request.detailsHash ?? "") ||
          (request.schedule !== undefined && !hasScheduleEvidence(request.schedule)) ||
          (request.operation === "reschedule" && !request.schedule) ||
          mutationDigest(request, request.detailsHash) !== row.request_hash) return null;
    } else {
      request.legacyDateUnverified = request.operation !== "cancel";
      delete request.schedule;
    }
  } else {
    if (request.receiptContextVersion !== undefined) return null;
    const { requestHash, idempotencyKey, ...payload } = request;
    if (hash(JSON.stringify(payload)) !== requestHash) return null;
    request.legacyDateUnverified = request.operation !== "cancel" && !request.schedule;
  }
  return request;
}

function validatedStoredReceipt(row) {
  try {
    const request = row.dispatch_claimed_at && readRecoveryContext(row.tenant_id, row);
    // Historical receipts without a recomputable commitment are review-only.
    return request?.receiptContextVersion === 2 ? validateReceipt(request, row.receipt) : unconfirmed;
  } catch {
    return unconfirmed;
  }
}

async function reconcileSchedulingReceipt(tenantId, row, options = {}) {
  try {
    if (!row.dispatch_claimed_at) return unconfirmed;
    const request = readRecoveryContext(tenantId, row);
    if (!request) return unconfirmed;
    const env = options.env ?? process.env;
    const endpoint = configuredEndpoint(tenantId, env);
    if (!endpoint || hash(endpoint.href) !== row.provider_binding) return unconfirmed;
    const readiness = require("../security/pilotReadiness");
    if (Object.hasOwn(request, "revision") && request.receiptContextVersion !== undefined) {
      if (!await readiness.hasHistoricalVerification(readinessQuery(options), tenantId, request)) return unconfirmed;
    } else if (await readiness.isManaged(readinessQuery(options), tenantId, env)) return unconfirmed;
    const { requestHash, idempotencyKey } = request;
    const lookup = { tenantId, operation: "reconcile", mutationOperation: request.operation, requestHash, idempotencyKey };
    return validateReceipt(request, await postReceipt(endpoint, lookup, options));
  } catch {
    return unconfirmed;
  }
}

// Existing scheduling callers consume status only. Quote and booking callers use
// the same transport and receipt validation to obtain a bound quote.
async function dispatchSchedulingRequest(context, request, options) {
  return (await dispatchSchedulingReceipt(context, request, options)).status;
}

module.exports = { prepareSchedulingRequest, dispatchSchedulingRequest, dispatchSchedulingReceipt, bindMutation, reconcileSchedulingReceipt, describeSchedulingEndpoint, schedulingRequirements, reservePilotGrant, serializeRecoveryContext, createDispatchPermit, validatedStoredReceipt };
