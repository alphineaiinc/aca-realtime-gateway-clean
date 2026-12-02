"use strict";
// Isolated synthetic SQLite evidence only. Never mount in the ACA runtime.
const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");
const { createTerms, quote } = require("./subscriptionPricingEvaluation");
const { installFinalization } = require("./offlineCommercialFinalization");
const { installFinancialReconciliation } = require("./offlineFinancialReconciliation");
const fail = code => { throw Error(code); };
function exact(obj, keys) {
  if (!obj || Object.getPrototypeOf(obj) !== Object.prototype || Reflect.ownKeys(obj).length !== keys.length ||
      keys.some(k => !Object.hasOwn(obj,k) || !Object.hasOwn(Object.getOwnPropertyDescriptor(obj,k),"value"))) fail("INVALID_SHAPE");
}
function scope(s) {
  exact(s,["tenantId","period","currency"]);
  if (!Number.isSafeInteger(s.tenantId) || s.tenantId < 1 || typeof s.period !== "string" ||
      !/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(s.period) || !["CAD","USD"].includes(s.currency)) fail("INVALID_SCOPE");
  return Object.freeze({tenantId:s.tenantId,period:s.period,currency:s.currency});
}
const sameScope = (a,b) => a.tenantId===b.tenantId && a.period===b.period && a.currency===b.currency;
function canonical(t) { const {digest,...body}=t; return JSON.stringify(body); }
const hash = body => createHash("sha256").update(body).digest("hex");
const validDigest = d => typeof d==="string" && /^[a-f0-9]{64}$/.test(d);
const order = (a,b) => a.eventId<b.eventId?-1:a.eventId>b.eventId?1:0;
function openOfflineStore({filename,fixtureOnly,readVerifiedSyntheticUsage,readVerifiedSyntheticFinalization,readVerifiedSyntheticAdjudication,readVerifiedSyntheticInvoice}) {
  if (fixtureOnly !== true || typeof filename !== "string" || !filename || typeof readVerifiedSyntheticUsage !== "function") fail("FIXTURE_ONLY");
  const db=new DatabaseSync(filename);
  try {
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS offline_terms(tenant INTEGER NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL CHECK(currency IN ('CAD','USD')), body TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64), PRIMARY KEY(tenant,period), UNIQUE(tenant,period,currency)) STRICT;
      CREATE TABLE IF NOT EXISTS offline_usage(tenant INTEGER NOT NULL, event TEXT NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, route TEXT NOT NULL, seconds INTEGER NOT NULL CHECK(seconds>0), PRIMARY KEY(tenant,event), FOREIGN KEY(tenant,period,currency) REFERENCES offline_terms(tenant,period,currency)) STRICT;
      CREATE TRIGGER IF NOT EXISTS offline_terms_no_update BEFORE UPDATE ON offline_terms BEGIN SELECT RAISE(ABORT,'IMMUTABLE_TERMS'); END;
      CREATE TRIGGER IF NOT EXISTS offline_terms_no_delete BEFORE DELETE ON offline_terms BEGIN SELECT RAISE(ABORT,'IMMUTABLE_TERMS'); END;
      CREATE TRIGGER IF NOT EXISTS offline_usage_no_update BEFORE UPDATE ON offline_usage BEGIN SELECT RAISE(ABORT,'IMMUTABLE_USAGE'); END;
      CREATE TRIGGER IF NOT EXISTS offline_usage_no_delete BEFORE DELETE ON offline_usage BEGIN SELECT RAISE(ABORT,'IMMUTABLE_USAGE'); END;
      CREATE TABLE IF NOT EXISTS offline_receipts(tenant INTEGER NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64), body TEXT NOT NULL, PRIMARY KEY(tenant,period,currency,digest), FOREIGN KEY(tenant,period,currency) REFERENCES offline_terms(tenant,period,currency)) STRICT;
      CREATE TABLE IF NOT EXISTS offline_closures(tenant INTEGER NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(tenant,period), FOREIGN KEY(tenant,period,currency,digest) REFERENCES offline_receipts(tenant,period,currency,digest)) STRICT;
      CREATE TABLE IF NOT EXISTS offline_late_usage(tenant INTEGER NOT NULL, event TEXT NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, route TEXT NOT NULL, seconds INTEGER NOT NULL CHECK(seconds>0), PRIMARY KEY(tenant,event), FOREIGN KEY(tenant,period,currency) REFERENCES offline_terms(tenant,period,currency)) STRICT;
      CREATE TRIGGER IF NOT EXISTS offline_usage_closed BEFORE INSERT ON offline_usage WHEN EXISTS(SELECT 1 FROM offline_closures WHERE tenant=NEW.tenant AND period=NEW.period) OR EXISTS(SELECT 1 FROM offline_late_usage WHERE tenant=NEW.tenant AND event=NEW.event) BEGIN SELECT RAISE(ABORT,'PERIOD_CLOSED_OR_LATE'); END;
      CREATE TRIGGER IF NOT EXISTS offline_late_guard BEFORE INSERT ON offline_late_usage WHEN NOT EXISTS(SELECT 1 FROM offline_closures WHERE tenant=NEW.tenant AND period=NEW.period AND currency=NEW.currency) OR EXISTS(SELECT 1 FROM offline_usage WHERE tenant=NEW.tenant AND event=NEW.event) BEGIN SELECT RAISE(ABORT,'INVALID_LATE_USAGE'); END;
      CREATE TRIGGER IF NOT EXISTS offline_receipts_closed BEFORE INSERT ON offline_receipts WHEN EXISTS(SELECT 1 FROM offline_closures WHERE tenant=NEW.tenant AND period=NEW.period) BEGIN SELECT RAISE(ABORT,'PERIOD_CLOSED'); END;
    `);
    for (const [table,key] of [["offline_receipts","tenant=NEW.tenant AND period=NEW.period AND currency=NEW.currency AND digest=NEW.digest"],["offline_closures","tenant=NEW.tenant AND period=NEW.period"],["offline_late_usage","tenant=NEW.tenant AND event=NEW.event"]]) {
      for (const op of ["UPDATE","DELETE"]) db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT,'IMMUTABLE_PERIOD_EVIDENCE'); END;`);
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_replace BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${key}) BEGIN SELECT RAISE(ABORT,'IMMUTABLE_PERIOD_EVIDENCE'); END;`);
    }
  } catch(e) { db.close(); throw e; }
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try { const result=fn(); db.exec("COMMIT"); return result; }
    catch(e) { db.exec("ROLLBACK"); throw e; }
  }
  function load(s) {
    const row=db.prepare("SELECT currency,body,digest FROM offline_terms WHERE tenant=? AND period=?").get(s.tenantId,s.period);
    if (!row || row.currency!==s.currency) fail("TERMS_NOT_FOUND");
    let t;
    try { t=createTerms(JSON.parse(row.body)); } catch { fail("TERMS_INTEGRITY"); }
    if (!sameScope(t,s) || canonical(t)!==row.body || t.digest!==row.digest) fail("TERMS_INTEGRITY");
    return t;
  }
  function register(input) {
    const t=createTerms(input), s=scope({tenantId:t.tenantId,period:t.period,currency:t.currency});
    return transaction(()=>{
      const old=db.prepare("SELECT currency FROM offline_terms WHERE tenant=? AND period=?").get(s.tenantId,s.period);
      if (old) {
        if (old.currency!==s.currency || load(s).digest!==t.digest) fail("PERIOD_TERMS_CONFLICT");
        return Object.freeze({inserted:false,digest:t.digest});
      }
      db.prepare("INSERT INTO offline_terms VALUES(?,?,?,?,?)").run(s.tenantId,s.period,s.currency,canonical(t),t.digest);
      return Object.freeze({inserted:true,digest:t.digest});
    });
  }
  const args=s=>[s.tenantId,s.period,s.currency];
  function rows(table,s) { return db.prepare(`SELECT event AS eventId,route AS routeId,seconds FROM ${table} WHERE tenant=? AND period=? AND currency=? ORDER BY event`).all(...args(s)).map(r=>({...r})); }
  function closure(s) { return db.prepare("SELECT digest FROM offline_closures WHERE tenant=? AND period=? AND currency=?").get(...args(s)); }
  function evaluation(s,t,events) {
    const totals=new Map();
    for(const e of events) {
      const total=(totals.get(e.routeId)||0)+e.seconds;
      if(!Number.isSafeInteger(total)) fail("UNSAFE_USAGE_TOTAL");
      totals.set(e.routeId,total);
    }
    const result=quote(t,{...s,routes:[...totals].map(([routeId,seconds])=>({routeId,seconds}))});
    const body=JSON.stringify({version:1,...s,termsDigest:t.digest,events:[...events].sort(order),quote:result});
    return {body,digest:hash(body),quote:result};
  }
  function readReceipt(s,t,digest) {
    if(!validDigest(digest)) fail("INVALID_RECEIPT_DIGEST");
    const row=db.prepare("SELECT body FROM offline_receipts WHERE tenant=? AND period=? AND currency=? AND digest=?").get(...args(s),digest);
    if(!row) fail("RECEIPT_NOT_FOUND");
    let rebuilt;
    try {
      const parsed=JSON.parse(row.body), stored=new Map(rows("offline_usage",s).map(e=>[e.eventId,e]));
      if(!Array.isArray(parsed.events) || new Set(parsed.events.map(e=>e.eventId)).size!==parsed.events.length || parsed.events.some(e=>JSON.stringify(stored.get(e.eventId))!==JSON.stringify(e))) fail("RECEIPT_INTEGRITY");
      rebuilt=evaluation(s,t,parsed.events);
    } catch { fail("RECEIPT_INTEGRITY"); }
    if(rebuilt.body!==row.body || rebuilt.digest!==digest) fail("RECEIPT_INTEGRITY");
    return rebuilt;
  }
  function closedEvaluation(s,t,c) {
    const stored=readReceipt(s,t,c.digest), current=evaluation(s,t,rows("offline_usage",s));
    if(stored.body!==current.body) fail("CLOSURE_INTEGRITY");
    return stored;
  }
  function reconcileLocked(s,t,authoritativeSnapshot) {
    const c=closure(s), frozen=c?closedEvaluation(s,t,c):null;
    finalization.verifyStored(s,t,c);
    const snapshot=authoritativeSnapshot===undefined?readVerifiedSyntheticUsage(s):authoritativeSnapshot;
    exact(snapshot,["tenantId","period","currency","complete","events"]);
    if (!sameScope(snapshot,s) || snapshot.complete!==true || !Array.isArray(snapshot.events) || snapshot.events.length>10000) fail("INVALID_SYNTHETIC_SNAPSHOT");
    const routes=new Set(t.routes.map(r=>r.routeId)), seen=new Set();
    let inserted=0, quarantined=0;
    for (const e of snapshot.events) {
      exact(e,["tenantId","period","currency","eventId","kind","routeId","seconds"]);
      if (!sameScope(e,s) || e.kind!=="voice_seconds" || typeof e.eventId!=="string" || !/^[A-Za-z0-9:_-]{1,128}$/.test(e.eventId) ||
          seen.has(e.eventId) || !routes.has(e.routeId) || !Number.isSafeInteger(e.seconds) || e.seconds<=0) fail("INVALID_SYNTHETIC_EVENT");
      seen.add(e.eventId);
      const accepted=db.prepare("SELECT period,currency,route,seconds FROM offline_usage WHERE tenant=? AND event=?").get(s.tenantId,e.eventId);
      const late=db.prepare("SELECT period,currency,route,seconds FROM offline_late_usage WHERE tenant=? AND event=?").get(s.tenantId,e.eventId);
      const prior=accepted||late;
      if (prior) {
        if ((accepted&&late) || (late&&!c) || prior.period!==s.period || prior.currency!==s.currency || prior.route!==e.routeId || prior.seconds!==e.seconds) fail("USAGE_IDENTITY_CONFLICT");
      } else if(c) {
        db.prepare("INSERT INTO offline_late_usage VALUES(?,?,?,?,?,?)").run(s.tenantId,e.eventId,s.period,s.currency,e.routeId,e.seconds); quarantined++;
      } else {
        db.prepare("INSERT INTO offline_usage VALUES(?,?,?,?,?,?)").run(s.tenantId,e.eventId,s.period,s.currency,e.routeId,e.seconds); inserted++;
      }
    }
    const accepted=rows("offline_usage",s), late=rows("offline_late_usage",s);
    if(accepted.length+late.length!==seen.size || [...accepted,...late].some(r=>!seen.has(r.eventId))) fail("INCOMPLETE_OR_STALE_SNAPSHOT");
    const ev=frozen||evaluation(s,t,accepted);
    if(!c) {
      const prior=db.prepare("SELECT body FROM offline_receipts WHERE tenant=? AND period=? AND currency=? AND digest=?").get(...args(s),ev.digest);
      if(prior) { if(prior.body!==ev.body) fail("RECEIPT_INTEGRITY"); }
      else db.prepare("INSERT INTO offline_receipts VALUES(?,?,?,?,?)").run(...args(s),ev.digest,ev.body);
    }
    return Object.freeze({inserted,eventCount:accepted.length,quote:ev.quote,syntheticOnly:true,receiptDigest:ev.digest,closed:!!c,quarantined,quarantineCount:late.length});
  }
  function reconcile(input) { const s=scope(input); return transaction(()=>reconcileLocked(s,load(s))); }
  function closePeriod(input,expectedDigest) {
    if(readVerifiedSyntheticFinalization!==undefined) fail("USE_AUTHORITATIVE_FINALIZATION");
    const s=scope(input);
    if(!validDigest(expectedDigest)) fail("INVALID_RECEIPT_DIGEST");
    return transaction(()=>{
      const t=load(s), c=closure(s);
      if(c) {
        const ev=closedEvaluation(s,t,c);
        if(ev.digest!==expectedDigest) fail("CLOSURE_RECEIPT_CONFLICT");
        return Object.freeze({closed:true,inserted:false,receiptDigest:ev.digest,syntheticOnly:true});
      }
      readReceipt(s,t,expectedDigest);
      const current=reconcileLocked(s,t);
      if(current.receiptDigest!==expectedDigest) fail("STALE_CLOSURE_RECEIPT");
      db.prepare("INSERT INTO offline_closures VALUES(?,?,?,?)").run(...args(s),expectedDigest);
      return Object.freeze({closed:true,inserted:true,receiptDigest:expectedDigest,syntheticOnly:true});
    });
  }
  function getReceipt(input,digest) {
    const s=scope(input);
    return transaction(()=>{
      const ev=readReceipt(s,load(s),digest);
      return Object.freeze({receiptDigest:ev.digest,body:ev.body,quote:ev.quote,syntheticOnly:true});
    });
  }
  let finalization, financial;
  try { finalization=installFinalization(db,{scope,transaction,load,closure,closedEvaluation,rows,readReceipt,reconcileLocked,readVerifiedSyntheticFinalization,readVerifiedSyntheticAdjudication});
    financial=installFinancialReconciliation(db,{scope,transaction,load,closure,closedEvaluation,finalization,readVerifiedSyntheticInvoice}); }
  catch(e) { db.close(); throw e; }
  return Object.freeze({register,reconcile,closePeriod,getReceipt,finalizePeriod:finalization.finalizePeriod,adjudicateLateUsage:finalization.adjudicateLateUsage,reconcileInvoice:financial.reconcileInvoice,recordAdjustmentReviews:financial.recordAdjustmentReviews,close:()=>db.close()});
}
module.exports={openOfflineStore};
