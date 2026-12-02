"use strict";
// Offline planning only. No ledger, entitlement, payment, provider or runtime authority.
const { createHash } = require("node:crypto");
const issued = new WeakSet();
const MAX = BigInt(Number.MAX_SAFE_INTEGER);
const BPS = 10000n;
const reject = code => { throw Error(code); };
function shape(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== keys.length ||
      keys.some(k => !Object.hasOwn(value,k) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value,k),"value"))) reject("INVALID_SHAPE");
}
function integer(value, min=0, max=Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) reject("INVALID_INTEGER");
  return BigInt(value);
}
function safe(value) {
  if (value < 0n || value > MAX) reject("UNSAFE_RESULT");
  return Number(value);
}
const ceil = (n,d) => (n+d-1n)/d;
const routeId = x => typeof x === "string" && /^[A-Z0-9_-]{1,64}$/.test(x);
const currency = x => x === "CAD" || x === "USD";
function withinMargin(revenue, cost, fee, margin) {
  const reserve = ceil(revenue*fee,BPS);
  return (revenue-cost-reserve)*BPS >= revenue*margin;
}
function createTerms(input) {
  shape(input,["tenantId","period","currency","baseMinor","includedMinutes","overageMinorPerMinute","fixedCostMinor","paymentBps","resellerBps","targetMarginBps","routes"]);
  integer(input.tenantId,1);
  if (typeof input.period !== "string" || !/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(input.period) || !currency(input.currency)) reject("INVALID_SCOPE");
  const base = integer(input.baseMinor,1), included = integer(input.includedMinutes), overage = integer(input.overageMinorPerMinute,1), fixed = integer(input.fixedCostMinor);
  safe(included*60n);
  const payment = integer(input.paymentBps,0,9999), reseller = integer(input.resellerBps,0,9999), margin = integer(input.targetMarginBps,1,9999), fee = payment+reseller;
  const remainder = BPS-fee-margin;
  if (remainder <= 0n) reject("INFEASIBLE_MARGIN");
  if (!Array.isArray(input.routes) || input.routes.length < 1 || input.routes.length > 64) reject("INVALID_ROUTES");
  const seen = new Set();
  let worst = 0n;
  const routes = Array.from(input.routes,r => {
    shape(r,["routeId","currency","allInCostMinorPerMinute"]);
    if (!routeId(r.routeId) || seen.has(r.routeId) || r.currency !== input.currency) reject("INVALID_ROUTE_SCOPE");
    seen.add(r.routeId);
    const cost = integer(r.allInCostMinorPerMinute,1);
    if (cost > worst) worst = cost;
    return Object.freeze({routeId:r.routeId,currency:r.currency,allInCostMinorPerMinute:Number(cost)});
  }).sort((a,b)=>a.routeId < b.routeId ? -1 : a.routeId > b.routeId ? 1 : 0);
  if (!withinMargin(base,included*worst+fixed,fee,margin)) reject("BASE_MARGIN_BOUNDARY");
  if (overage*remainder < worst*BPS) reject("OVERAGE_MARGIN_BOUNDARY");
  const terms = {tenantId:input.tenantId,period:input.period,currency:input.currency,baseMinor:Number(base),includedMinutes:Number(included),overageMinorPerMinute:Number(overage),fixedCostMinor:Number(fixed),paymentBps:Number(payment),resellerBps:Number(reseller),targetMarginBps:Number(margin),routes:Object.freeze(routes)};
  const snapshot = Object.freeze({...terms,digest:createHash("sha256").update(JSON.stringify(terms)).digest("hex")});
  issued.add(snapshot);
  return snapshot;
}
function quote(terms, usage) {
  if (!issued.has(terms)) reject("UNISSUED_TERMS");
  shape(usage,["tenantId","period","currency","routes"]);
  if (usage.tenantId !== terms.tenantId || usage.period !== terms.period || usage.currency !== terms.currency) reject("USAGE_SCOPE_MISMATCH");
  if (!Array.isArray(usage.routes) || usage.routes.length > terms.routes.length) reject("INVALID_USAGE_ROUTES");
  const rates = new Map(terms.routes.map(r=>[r.routeId,BigInt(r.allInCostMinorPerMinute)]));
  const seen = new Set();
  let seconds=0n, weighted=0n;
  for (const r of usage.routes) {
    shape(r,["routeId","seconds"]);
    if (!rates.has(r.routeId) || seen.has(r.routeId)) reject("UNAPPROVED_OR_DUPLICATE_ROUTE");
    seen.add(r.routeId);
    const n=integer(r.seconds);
    seconds+=n; weighted+=n*rates.get(r.routeId);
  }
  const allowance=BigInt(terms.includedMinutes)*60n;
  const included=seconds < allowance ? seconds : allowance;
  const extra=seconds-included;
  const overage=ceil(extra*BigInt(terms.overageMinorPerMinute),60n);
  const revenue=BigInt(terms.baseMinor)+overage;
  const cost=ceil(weighted,60n)+BigInt(terms.fixedCostMinor);
  const fee=BigInt(terms.paymentBps)+BigInt(terms.resellerBps);
  const reserve=ceil(revenue*fee,BPS);
  if (!withinMargin(revenue,cost,fee,BigInt(terms.targetMarginBps))) reject("QUOTE_MARGIN_BOUNDARY");
  return Object.freeze({tenantId:terms.tenantId,period:terms.period,currency:terms.currency,termsDigest:terms.digest,baseMinor:terms.baseMinor,totalSeconds:safe(seconds),includedSeconds:safe(included),overageSeconds:safe(extra),overageMinor:safe(overage),totalMinor:safe(revenue),modeledCostMinor:safe(cost),feeReserveMinor:safe(reserve),contributionMinor:safe(revenue-cost-reserve),evaluationOnly:true,entitlementsGranted:false,paymentAuthorized:false});
}
module.exports={createTerms,quote};
