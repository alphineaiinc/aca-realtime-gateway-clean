"use strict";

const { createHash } = require("node:crypto");
const { isValidatedRoutingContext } = require("./tenantResolver");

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
  if (operation === "cancel" || operation === "reschedule") {
    payload.referenceSlot = intent.scheduling.reference_slot;
  }
  if (operation === "book") {
    if (!verifiedQuotes.has(quote)) throw new Error("UNVERIFIED_SCHEDULING_QUOTE");
    payload.quote = quote;
    const quotedHash = hash(JSON.stringify({ ...target, operation: "quote", details }));
    if (payload.quote.requestHash !== quotedHash) throw new Error("QUOTE_REQUEST_MISMATCH");
  }
  const requestHash = hash(JSON.stringify(payload));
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

function authorizePilotConnection(tenantId, request, binding, options = {}, sessionSchema) {
  const env = options.env ?? process.env;
  if (env.ACA_PILOT_READINESS_ENABLED !== "true") return true;
  const query = options.readinessQuery ?? ((text, values) =>
    require("../db/pool").query({ text, values, query_timeout: 4000 }));
  return require("../security/pilotReadiness").authorizeConnection(tenantId, request, binding, env, query, sessionSchema);
}

function matchesContext(context, request) {
  return isValidatedRoutingContext(context) && request && Object.hasOwn(outcomes, request.operation) &&
    JSON.stringify(request) === JSON.stringify(prepareSchedulingRequest(context, request.intent, request.details, request.quote));
}

function bindMutation(context, request, env) {
  if (!mutations.has(request?.operation) || !matchesContext(context, request)) throw new Error("INVALID_MUTATION");
  return describeSchedulingEndpoint(context.tenantId, env);
}

async function postReceipt(endpoint, request, { fetchImpl = globalThis.fetch, timeoutMs = 4000 }) {
  const response = await fetchImpl(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "content-type": "application/json", "idempotency-key": request.idempotencyKey },
    body: JSON.stringify(request),
  });
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  return readReceipt(response.body);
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
    if (!await authorizePilotConnection(context.tenantId, request, hash(endpoint.href), options, context.schema)) {
      return { status: "not_configured" };
    }
    return validateReceipt(request, await postReceipt(endpoint, request, options));
  } catch {
    return unconfirmed;
  }
}

async function reconcileSchedulingReceipt(tenantId, row, options = {}) {
  try {
    const request = JSON.parse(row.payload);
    const { requestHash, idempotencyKey, ...payload } = request;
    if (request.tenantId !== tenantId || request.callSid !== row.call_sid ||
        request.operation !== row.operation || !mutations.has(request.operation) ||
        requestHash !== row.request_hash || hash(JSON.stringify(payload)) !== requestHash ||
        idempotencyKey !== row.idempotency_key ||
        hash(JSON.stringify([tenantId, request.callSid, request.operation])) !== idempotencyKey) return unconfirmed;
    const endpoint = configuredEndpoint(tenantId, options.env ?? process.env);
    if (!endpoint || hash(endpoint.href) !== row.provider_binding ||
        !await authorizePilotConnection(tenantId, request, row.provider_binding, options)) return unconfirmed;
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

module.exports = { prepareSchedulingRequest, dispatchSchedulingRequest, dispatchSchedulingReceipt, bindMutation, reconcileSchedulingReceipt, describeSchedulingEndpoint, schedulingRequirements, authorizePilotConnection };
