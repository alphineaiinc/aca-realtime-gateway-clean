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
    if (!subscription || typeof subscription !== "object" || Array.isArray(subscription)) throw Error("INVALID_COMMERCIAL_TERMS");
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
    if (!costs || typeof costs !== "object" || Array.isArray(costs)) throw Error("INVALID_COMMERCIAL_TERMS");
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

// Internal offline reporting only. Evidence comes from existing persisted interfaces.
async function measureExpansionReadiness(pool, { tenantId, country, month, rawConfig, env = {} }) {
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0) throw Error("INVALID_TENANT");
  if (typeof country !== "string" || !/^[A-Z]{2}$/.test(country)) throw Error("INVALID_COUNTRY");
  const period = parseMonth(month);
  if (!period) throw Error("INVALID_PERIOD");

  const { rows } = await pool.query("SELECT region, preferred_lang FROM public.master_tenants WHERE id=$1", [tenantId]);
  if (rows.length !== 1 || rows[0].region !== country) return null;

  const { classifyVoiceLocale } = require("../voice/voiceLocale");
  const voice = classifyVoiceLocale(rows[0].preferred_lang);
  let pilot;
  try {
    pilot = await require("../security/pilotReadiness").status(pool.query.bind(pool), tenantId, env);
  } catch (error) {
    if (error.readinessCode !== "pilot_storage_unavailable") throw error;
  }
  let costs;
  try {
    costs = (await getCommercialReadiness(pool, tenantId, month, rawConfig))?.operatingCosts;
  } catch (error) {
    if (!(error instanceof SyntaxError) && !/^INVALID_COMMERCIAL_|^INVALID_APPROVAL_STATUS$/.test(error.message)) throw error;
  }

  // Stored transaction outcomes are not proof of successful calls or live pilot performance.
  const terminalSchedulingOutcomes = await require("./terminalOutcomes").measureTerminalOutcomes(pool, { tenantId, ...period });
  const hasMeteredUsage = costs?.lines.some(line => line.quantity !== "0");
  // The pilot status is read separately from the initial tenant profile.
  // A verified newer profile must not be attributed to the earlier country/language.
  const matchingPilot = pilot?.status === "verified" && pilot.verificationStale === false &&
    pilot.requirements?.region === country &&
    pilot.requirements?.language === rows[0].preferred_lang;
  return {
    country, month,
    evidence: {
      marketEvaluation: "unknown",
      providerEligibility: "unknown",
      numberOwnership: "unknown",
      carrierAuthentication: "unknown",
      tenantIsolation: "unknown",
      languageCapability: voice.recognition && voice.synthesis ? "configured" :
        voice.evaluationOnly ? "evaluation_only" : "unknown",
      workflowBehavior: matchingPilot ? "configuration_verified" : "unknown",
      securityVerification: "unknown",
      legalPrivacyApproval: "unknown",
      operatingEconomics: hasMeteredUsage ? "metered_subtotal_only" : "unknown",
      paymentSettlement: "unknown",
      pilotPerformance: "unknown",
      operationalSupport: "unknown",
    },
    terminalSchedulingOutcomes,
    pilotConfiguration: pilot?.status === "verified" && !matchingPilot ? "unknown" : pilot?.status ?? "unknown",
    meteredSubtotalMicros: hasMeteredUsage ? costs.totalMicros : null,
    totalOperatingCostMicros: null,
    dispatchAuthority: "not_authorized",
    operationalAcceptance: "hold",
  };
}

module.exports = { getCommercialReadiness, measureExpansionReadiness, parseMonth };
