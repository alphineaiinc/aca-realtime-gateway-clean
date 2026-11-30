"use strict";

const { createHash } = require("node:crypto");
const { isValidatedRoutingContext } = require("./tenantResolver");

const hash = (value) => createHash("sha256").update(value).digest("hex");
const outcomes = {
  availability: ["available", "unavailable"],
  cancel: ["cancelled", "rejected"],
  reschedule: ["rescheduled", "rejected"],
};

function prepareSchedulingRequest(context, intentName, slots) {
  if (!isValidatedRoutingContext(context)) throw new Error("UNVERIFIED_ROUTING_CONTEXT");
  const intent = context.schema.intents.find((entry) => entry.intent === intentName);
  const operation = intent?.scheduling?.operation;
  if (!Object.hasOwn(outcomes, operation)) throw new Error("SCHEDULING_NOT_CONFIGURED");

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
  if (operation !== "availability") payload.referenceSlot = intent.scheduling.reference_slot;
  const requestHash = hash(JSON.stringify(payload));
  // Mutations keep the same key even when details change. The provider must reject
  // a different request hash for an existing key, including after a restart.
  const idempotencyKey = operation === "availability" ? requestHash :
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

async function dispatchSchedulingRequest(context, request, {
  env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 4000,
} = {}) {
  try {
    if (!isValidatedRoutingContext(context) ||
        !request ||
        JSON.stringify(request) !== JSON.stringify(prepareSchedulingRequest(context, request.intent, request.details))) {
      return "unconfirmed";
    }
    const endpoints = JSON.parse(env.ACA_SCHEDULING_PROVIDER_ENDPOINTS || "{}");
    if (!endpoints || typeof endpoints !== "object" || Array.isArray(endpoints) ||
        !Object.hasOwn(endpoints, context.tenantId) || typeof endpoints[context.tenantId] !== "string") {
      return "not_configured";
    }
    const endpoint = new URL(endpoints[context.tenantId]);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      return "not_configured";
    }
    const response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "content-type": "application/json", "idempotency-key": request.idempotencyKey },
      body: JSON.stringify(request),
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      return "unconfirmed";
    }
    const receipt = await readReceipt(response.body);
    if (receipt?.tenantId !== request.tenantId || receipt.operation !== request.operation ||
        receipt.idempotencyKey !== request.idempotencyKey || receipt.requestHash !== request.requestHash ||
        typeof receipt.receiptId !== "string" || !receipt.receiptId.trim() ||
        !outcomes[request.operation].includes(receipt.status)) return "unconfirmed";
    return receipt.status;
  } catch {
    return "unconfirmed";
  }
}

module.exports = { prepareSchedulingRequest, dispatchSchedulingRequest };
