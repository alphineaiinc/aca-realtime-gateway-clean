"use strict";

const { summarizeUsage } = require("./billableUsage");

function parseMonth(month) {
  if (typeof month !== "string" || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [year, number] = month.split("-").map(Number);
  return { start: new Date(Date.UTC(year, number - 1)), end: new Date(Date.UTC(year, number)) };
}

function unsigned(value) {
  if ((typeof value !== "string" && typeof value !== "bigint" && !Number.isSafeInteger(value)) || !/^\d{1,25}$/.test(String(value))) {
    throw Error("INVALID_COMMERCIAL_VALUE");
  }
  return BigInt(value);
}

async function getCommercialReadiness(pool, tenantId, month, rawConfig) {
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0) throw Error("INVALID_TENANT");
  const period = parseMonth(month);
  if (!period) throw Error("INVALID_PERIOD");
  const config = JSON.parse(rawConfig || "{}");
  const selected = config?.[String(tenantId)]?.[month];
  if (!selected) return null;
  if (typeof selected !== "object" || Array.isArray(selected)) throw Error("INVALID_COMMERCIAL_TERMS");
  const { costs, subscription } = selected;
  if (costs === undefined && subscription === undefined) throw Error("INVALID_COMMERCIAL_TERMS");
  const result = { month, currency: "USD", operatingCosts: null, subscription: null };
  if (subscription !== undefined) {
    const { monthlyCents, status, approvalRef } = subscription;
    if (!(status === "proposed" && approvalRef === undefined) &&
        !(status === "owner_approved" && typeof approvalRef === "string" && /^[a-zA-Z0-9/_-]{1,100}$/.test(approvalRef))) {
      throw Error("INVALID_APPROVAL_STATUS");
    }
    // A configured reference is provenance to review, never proof of owner approval.
    result.subscription = { monthlyCents: unsigned(monthlyCents).toString(),
      status: status === "owner_approved" ? "approval_unverified" : status, ...(approvalRef ? { approvalRef } : {}) };
  }
  if (costs !== undefined) {
    const units = [["voice_seconds", costs.voiceSecondMicros], ["ai_tokens", costs.aiTokenMicros]];
    const rates = units.map(([unit, rate]) => [unit, unsigned(rate)]);
    const usage = await summarizeUsage(pool, { tenantId, ...period });
    let total = 0n;
    const lines = rates.map(([unit, rate]) => {
      // The existing NUMERIC usage ledger returns integral metering at its stored scale.
      const metered = usage[unit];
      const quantity = unsigned(typeof metered === "string" ? metered.replace(/\.0+$/, "") : metered);
      const subtotal = rate * quantity;
      total += subtotal;
      return { unit, quantity: quantity.toString(), unitRateMicros: rate.toString(), subtotalMicros: subtotal.toString() };
    });
    result.operatingCosts = { basis: "configured_rates_times_verified_usage", lines, totalMicros: total.toString() };
  }
  return result;
}

module.exports = { getCommercialReadiness, parseMonth };
