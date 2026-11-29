// src/voice/callerNumberPolicy.js
"use strict";

// Pure caller callback-number policy (issue #177). No I/O, no logging, no
// provider types, no dependencies. Rules are data keyed by E.164 calling code;
// adding a market means adding a verified row. A calling code that has no row
// is never reported as validated.
//
// Numbering sources (verified 2026-11-28; see the PR for exact extracts):
// - ITU-T E.164 (02/26), in force: maximum 15 digits excluding the
//   international prefix (cl. 6.1); country code 1-3 digits (cl. 7.1);
//   the national (trunk) prefix is not part of the N(S)N (cl. 7.3.2).
// - Calling code 1 (NANP; Canada is one member): CNAC "North American
//   Numbering Plan" and NANPA "About the NANP": ten digits, NXX-NXX-XXXX,
//   N = 2-9. No trunk-prefix rule is used for this row.
// - Calling code 234 (Nigeria): ITU national numbering plan communication
//   from NCC of 1.XI.2023 and 6.XI.2023 (posted 2023-11-29): every listed
//   NDC has N(S)N minimum and maximum length 10; national prefix "0".
// - Calling code 91 (India): ITU NNP list (+91); TRAI consultation paper of
//   20.09.2019, para 2.8: fixed and mobile numbers are 10 digits excluding
//   the country code; dialling prefix "0".
// Spoken grouping is presentation only. Grouping is used only where the
// source shows it (NANP NXX-NXX-XXXX; Nigeria "201 XXX XXXX"); otherwise
// digits are read individually.

const E164_MAX_DIGITS = 15;
const BUFFER_MAX_DIGITS = 16;
// Conservative fallback when no verified plan applies (owner decision D3 for
// this pilot); not a universal minimum.
const UNKNOWN_CONTEXT_MIN_DIGITS = 10;

const NUMBERING_PLANS = Object.freeze([
  Object.freeze({
    callingCode: "1",
    label: "NANP",
    nsnLengths: Object.freeze([10]),
    nsnPattern: /^[2-9]\d{2}[2-9]\d{6}$/,
    trunkPrefixes: Object.freeze([]),
    grouping: Object.freeze([3, 3, 4]),
  }),
  Object.freeze({
    callingCode: "234",
    label: "Nigeria",
    nsnLengths: Object.freeze([10]),
    nsnPattern: null,
    trunkPrefixes: Object.freeze(["0"]),
    grouping: Object.freeze([3, 3, 4]),
  }),
  Object.freeze({
    callingCode: "91",
    label: "India",
    nsnLengths: Object.freeze([10]),
    nsnPattern: null,
    trunkPrefixes: Object.freeze(["0"]),
    grouping: null,
  }),
]);

const DATE_TIME_PATTERNS = [
  /\b\d{4}-\d{1,2}-\d{1,2}\b/,
  /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/,
  /\b\d{1,2}[/]\d{1,2}\b/,
  /\b\d{1,2}:\d{2}\b/,
];

function findPlan(digits) {
  let best = null;
  for (const plan of NUMBERING_PLANS) {
    if (digits.startsWith(plan.callingCode)) {
      if (!best || plan.callingCode.length > best.callingCode.length) best = plan;
    }
  }
  return best;
}

function planByCallingCode(callingCode) {
  return NUMBERING_PLANS.find((p) => p.callingCode === String(callingCode || "")) || null;
}

function looksLikeDateOrTime(text) {
  const value = String(text || "");
  return DATE_TIME_PATTERNS.some((re) => re.test(value));
}

// Splits raw text into a leading plus marker (symbol or the spoken word
// "plus", owner decision D3) and its digits.
function parse(raw) {
  const text = String(raw || "");
  const firstDigit = text.search(/\d/);
  if (firstDigit < 0) return { raw: text, hasPlus: false, digits: "" };
  const prefix = text.slice(0, firstDigit);
  const hasPlus = /(?:\+|\bplus)\s*$/i.test(prefix);
  return { raw: text, hasPlus, digits: text.replace(/\D/g, "") };
}

function validLength(plan, nsn) {
  if (!plan.nsnLengths.includes(nsn.length)) return false;
  return plan.nsnPattern ? plan.nsnPattern.test(nsn) : true;
}

function result(fields) {
  return {
    status: "incomplete",
    digits: "",
    hasPlus: false,
    callingCode: null,
    nsn: null,
    e164: null,
    candidateE164: null,
    validated: false,
    final: false,
    ...fields,
  };
}

// The single completeness function used by the route, slot enforcement,
// extraction normalization and the workflow engine.
// status: empty | incomplete | complete | needs_confirmation | ambiguous |
//         too_long | not_a_number
// final: for "complete", no further digit could still make a valid number,
// so no settle window is needed; for "ambiguous", no further digit can repair
// the value, so the caller may be asked again at once.
function assess(raw, ctx = null) {
  const text = String(raw || "").trim();
  if (!text) return result({ status: "empty" });
  if (looksLikeDateOrTime(text)) return result({ status: "not_a_number" });

  const { hasPlus, digits } = parse(text);
  if (!digits) return result({ status: "not_a_number" });
  if (digits.length > E164_MAX_DIGITS) {
    return result({ status: "too_long", digits, hasPlus });
  }

  if (hasPlus) {
    // Unchanged from attempt 1: "+" then 0 is asked again at once (final).
    if (digits[0] === "0") return result({ status: "ambiguous", digits, hasPlus, final: true });
    const plan = findPlan(digits);
    if (plan) {
      const nsn = digits.slice(plan.callingCode.length);
      const maxLen = Math.max(...plan.nsnLengths);
      // E.164 cl. 7.3.2: the national (trunk) prefix is not part of the
      // N(S)N. An NSN led by the row's recorded trunk prefix is never
      // validated, final or E.164; the digits are kept as said and, once the
      // settle window passes, the caller is asked again (no stripping).
      const trunk = plan.trunkPrefixes.find((p) => nsn.startsWith(p));
      if (trunk) {
        const status = nsn.length - trunk.length < maxLen ? "incomplete" : "ambiguous";
        return result({ status, digits, hasPlus, callingCode: plan.callingCode, nsn });
      }
      if (validLength(plan, nsn)) {
        return result({
          status: "complete",
          digits,
          hasPlus,
          callingCode: plan.callingCode,
          nsn,
          e164: `+${digits}`,
          validated: true,
          final: nsn.length === maxLen,
        });
      }
      if (nsn.length < maxLen) {
        return result({ status: "incomplete", digits, hasPlus, callingCode: plan.callingCode, nsn });
      }
      // Full length but not a valid NSN: the caller may still be speaking,
      // so this is not final; the settle window decides.
      return result({ status: "ambiguous", digits, hasPlus, callingCode: plan.callingCode, nsn });
    }
    // Calling code without a verified row: generic bounds only, never validated.
    if (digits.length < UNKNOWN_CONTEXT_MIN_DIGITS) {
      return result({ status: "incomplete", digits, hasPlus });
    }
    return result({ status: "complete", digits, hasPlus, final: digits.length === E164_MAX_DIGITS });
  }

  // No plus. Verified context (seam; nothing passes it on main) can only
  // produce a candidate that the caller must confirm, never a stored E.164.
  const plan = ctx && ctx.callingCode ? planByCallingCode(ctx.callingCode) : null;
  if (plan) {
    let nsn = digits;
    const trunk = plan.trunkPrefixes.find((p) => nsn.startsWith(p) && validLength(plan, nsn.slice(p.length)));
    if (trunk) nsn = nsn.slice(trunk.length);
    if (validLength(plan, nsn)) {
      return result({
        status: "needs_confirmation",
        digits,
        callingCode: plan.callingCode,
        nsn,
        candidateE164: `+${plan.callingCode}${nsn}`,
      });
    }
  }

  if (digits.length < UNKNOWN_CONTEXT_MIN_DIGITS) return result({ status: "incomplete", digits });
  return result({ status: "complete", digits, final: digits.length === E164_MAX_DIGITS });
}

function isComplete(raw) {
  return assess(raw, null).status === "complete";
}

// Owner decision D1: validated E.164 where a verified plan supports it,
// otherwise the captured digits (keeping a caller-spoken plus) without
// guessing or truncating. Returns null for values that must not be stored.
function toStoredForm(raw) {
  const a = assess(raw, null);
  if (a.status === "too_long" || a.status === "not_a_number") return null;
  if (a.validated) return a.e164;
  if (a.status === "complete") return `${a.hasPlus ? "+" : ""}${a.digits}`;
  return String(raw);
}

// Provenance-aware accumulation of spoken chunks.
// input: { text, source: "interim" | "final", seq }
function accumulate(state, input) {
  const prev = state || { digits: "", hasPlus: false, overflow: false, last: null };
  const { text, source = "final", seq = null, segment = null } = input || {};
  if (prev.last && seq !== null && prev.last.seq === seq) return prev; // re-dispatch

  const parsed = parse(text);
  if (!parsed.digits) return prev;

  let base = prev.digits;
  let start = base.length;
  // Explicit segment provenance (lineage B) decides when it is supplied; with
  // no provenance on either side, the frozen PR #178 rule applies: a final
  // that starts with the interim's digits revises that interim.
  const sameSegment = segment !== null && prev.last && prev.last.segment === segment;
  const unprovenancedRevision =
    segment === null && prev.last && (prev.last.segment === null || prev.last.segment === undefined) &&
    source === "final" && parsed.digits.startsWith(prev.last.digits);
  if (
    prev.last &&
    prev.last.source === "interim" &&
    (source === "final" || source === "interim") &&
    (sameSegment || unprovenancedRevision)
  ) {
    start = prev.last.start;
    base = base.slice(0, start);
  }

  const hasPlus = start === 0 ? parsed.hasPlus : prev.hasPlus;
  let digits = base + parsed.digits;
  let overflow = prev.overflow;
  if (digits.length > BUFFER_MAX_DIGITS) {
    digits = digits.slice(0, BUFFER_MAX_DIGITS);
    overflow = true;
  }

  return {
    digits,
    hasPlus,
    overflow,
    last: { source, seq, segment, digits: parsed.digits, start },
  };
}

function captureValue(state) {
  if (!state || !state.digits) return "";
  return `${state.hasPlus ? "+" : ""}${state.digits}`;
}

function groupDigits(digits, grouping) {
  const parts = [];
  let index = 0;
  for (const size of grouping) {
    if (index >= digits.length) break;
    parts.push(digits.slice(index, index + size));
    index += size;
  }
  if (index < digits.length) parts.push(digits.slice(index));
  return parts.join(" ");
}

function spellDigits(digits) {
  return digits.split("").join(" ");
}

// Deterministic, complete read-back. Plan grouping only for a validated
// calling code with a sourced grouping; otherwise every digit individually.
function renderSpoken(raw) {
  const a = assess(raw, null);
  const parsed = parse(raw);
  const digits = parsed.digits;
  if (!digits) return String(raw || "");
  if (a.validated) {
    const plan = planByCallingCode(a.callingCode);
    const national = plan.grouping ? groupDigits(a.nsn, plan.grouping) : spellDigits(a.nsn);
    return `plus ${a.callingCode}, ${national}`;
  }
  return `${parsed.hasPlus ? "plus " : ""}${spellDigits(digits)}`;
}

const NUMBER_SPAN = /(?:\bplus\s+|\+)?\d(?:[\d\s().,/_-]*\d)?/gi;

// Cuts text to max characters without ending inside a digit sequence: a
// number that does not fit is removed whole rather than cut.
function truncatePreservingNumbers(text, max) {
  const value = String(text || "");
  if (value.length <= max) return value;
  let cut = max;
  for (const match of value.matchAll(NUMBER_SPAN)) {
    const start = match.index;
    const end = start + match[0].length;
    if (start < max && end > max) {
      cut = start;
      break;
    }
  }
  return value.slice(0, cut).replace(/[\s,;:-]+$/g, "").trim();
}

// Privacy: replaces every run of four or more digits (allowing spoken
// separators) with digit-count metadata. Used only on existing log sinks.
function redactDigitRuns(text) {
  if (text === null || text === undefined) return text;
  return String(text).replace(/\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)(?:[\s,/_-]+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)){3,}\b/gi, "[redacted spoken digits]").replace(NUMBER_SPAN, (span) => {
    const count = span.replace(/\D/g, "").length;
    return count >= 4 ? `[${count} digits]` : span;
  });
}

function redactForLog(value, depth = 0) {
  if (depth > 6) return "[redacted]";
  if (typeof value === "string") return redactDigitRuns(value);
  if (typeof value === "number" || typeof value === "bigint") return "[redacted numeric value]";
  if (Array.isArray(value)) return value.map((v) => redactForLog(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactForLog(v, depth + 1);
    return out;
  }
  return value;
}

function digitCount(text) {
  return String(text || "").replace(/\D/g, "").length;
}

module.exports = {
  NUMBERING_PLANS,
  E164_MAX_DIGITS,
  BUFFER_MAX_DIGITS,
  UNKNOWN_CONTEXT_MIN_DIGITS,
  parse,
  assess,
  isComplete,
  toStoredForm,
  looksLikeDateOrTime,
  accumulate,
  captureValue,
  renderSpoken,
  truncatePreservingNumbers,
  redactDigitRuns,
  redactForLog,
  digitCount,
};
