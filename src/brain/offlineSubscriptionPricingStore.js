"use strict";
// Isolated synthetic SQLite evidence only. Never mount in the ACA runtime.
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { createTerms, quote } = require("./subscriptionPricingEvaluation");
const fail = code => { throw Error(code); };
function exact(obj, keys) {
  if (!obj || Object.getPrototypeOf(obj) !== Object.prototype || Reflect.ownKeys(obj).length !== keys.length ||
      keys.some(k => !Object.hasOwn(obj,k) || !Object.hasOwn(Object.getOwnPropertyDescriptor(obj,k),"value"))) fail("INVALID_SHAPE");
}
function scope(s) {
  exact(s,["tenantId","period","currency"]);
  if (!Number.isSafeInteger(s.tenantId) || s.tenantId < 1 || typeof s.period !== "string" ||
      !/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(s.period) || !["CAD","USD"].includes(s.currency)) fail("INVALID_SCOPE");
  return Object.freeze({...s});
}
const sameScope = (a,b) => a.tenantId===b.tenantId && a.period===b.period && a.currency===b.currency;
function canonical(t) { const {digest,...body}=t; return JSON.stringify(body); }
function digest(value) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function validInstant(value) { return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && !Number.isNaN(Date.parse(value)); }
function openOfflineStore({filename,fixtureOnly,readVerifiedSyntheticUsage}) {
  if (fixtureOnly !== true || typeof filename !== "string" || !filename || typeof readVerifiedSyntheticUsage !== "function") fail("FIXTURE_ONLY");
  const db=new DatabaseSync(filename);
  try {
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS offline_terms(tenant INTEGER NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL CHECK(currency IN ('CAD','USD')), body TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64), PRIMARY KEY(tenant,period), UNIQUE(tenant,period,currency)) STRICT;
      CREATE TABLE IF NOT EXISTS offline_usage(tenant INTEGER NOT NULL, event TEXT NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, route TEXT NOT NULL, seconds INTEGER NOT NULL CHECK(seconds>0), PRIMARY KEY(tenant,event), FOREIGN KEY(tenant,period,currency) REFERENCES offline_terms(tenant,period,currency)) STRICT;
      CREATE TABLE IF NOT EXISTS offline_evaluation_receipts(tenant INTEGER NOT NULL, period TEXT NOT NULL, sequence INTEGER NOT NULL CHECK(sequence>0), snapshot_digest TEXT NOT NULL CHECK(length(snapshot_digest)=64), terms_digest TEXT NOT NULL CHECK(length(terms_digest)=64), body TEXT NOT NULL, PRIMARY KEY(tenant,period,sequence), UNIQUE(tenant,period,snapshot_digest), FOREIGN KEY(tenant,period) REFERENCES offline_terms(tenant,period)) STRICT;
      CREATE TABLE IF NOT EXISTS offline_period_closures(tenant INTEGER NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, snapshot_digest TEXT NOT NULL CHECK(length(snapshot_digest)=64), terms_digest TEXT NOT NULL CHECK(length(terms_digest)=64), event_count INTEGER NOT NULL CHECK(event_count>=0), closed_at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(tenant,period), FOREIGN KEY(tenant,period) REFERENCES offline_terms(tenant,period)) STRICT;
      CREATE TABLE IF NOT EXISTS offline_late_usage_quarantine(tenant INTEGER NOT NULL, event TEXT NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, route TEXT NOT NULL, seconds INTEGER NOT NULL CHECK(seconds>0), observed_at TEXT NOT NULL, reason TEXT NOT NULL CHECK(reason='PERIOD_ALREADY_CLOSED'), PRIMARY KEY(tenant,event), FOREIGN KEY(tenant,period) REFERENCES offline_terms(tenant,period)) STRICT;
      CREATE TRIGGER IF NOT EXISTS offline_terms_no_update BEFORE UPDATE ON offline_terms BEGIN SELECT RAISE(ABORT,'IMMUTABLE_TERMS'); END;
      CREATE TRIGGER IF NOT EXISTS offline_terms_no_delete BEFORE DELETE ON offline_terms BEGIN SELECT RAISE(ABORT,'IMMUTABLE_TERMS'); END;
      CREATE TRIGGER IF NOT EXISTS offline_usage_no_update BEFORE UPDATE ON offline_usage BEGIN SELECT RAISE(ABORT,'IMMUTABLE_USAGE'); END;
      CREATE TRIGGER IF NOT EXISTS offline_usage_no_delete BEFORE DELETE ON offline_usage BEGIN SELECT RAISE(ABORT,'IMMUTABLE_USAGE'); END;
      CREATE TRIGGER IF NOT EXISTS offline_receipts_no_update BEFORE UPDATE ON offline_evaluation_receipts BEGIN SELECT RAISE(ABORT,'IMMUTABLE_RECEIPT'); END;
      CREATE TRIGGER IF NOT EXISTS offline_receipts_no_delete BEFORE DELETE ON offline_evaluation_receipts BEGIN SELECT RAISE(ABORT,'IMMUTABLE_RECEIPT'); END;
      CREATE TRIGGER IF NOT EXISTS offline_closures_no_update BEFORE UPDATE ON offline_period_closures BEGIN SELECT RAISE(ABORT,'IMMUTABLE_CLOSURE'); END;
      CREATE TRIGGER IF NOT EXISTS offline_closures_no_delete BEFORE DELETE ON offline_period_closures BEGIN SELECT RAISE(ABORT,'IMMUTABLE_CLOSURE'); END;
      CREATE TRIGGER IF NOT EXISTS offline_quarantine_no_update BEFORE UPDATE ON offline_late_usage_quarantine BEGIN SELECT RAISE(ABORT,'IMMUTABLE_QUARANTINE'); END;
      CREATE TRIGGER IF NOT EXISTS offline_quarantine_no_delete BEFORE DELETE ON offline_late_usage_quarantine BEGIN SELECT RAISE(ABORT,'IMMUTABLE_QUARANTINE'); END;`);
  } catch(e) { db.close(); throw e; }
  function transaction(fn) {
    // BEGIN IMMEDIATE serializes reconciliation and closure across SQLite connections.
    db.exec("BEGIN IMMEDIATE");
    try { const result=fn(); db.exec("COMMIT"); return result; }
    catch(e) { try { db.exec("ROLLBACK"); } catch {} throw e; }
  }
  function load(s) {
    const row=db.prepare("SELECT currency,body,digest FROM offline_terms WHERE tenant=? AND period=?").get(s.tenantId,s.period);
    if (!row || row.currency!==s.currency) fail("TERMS_NOT_FOUND");
    let t;
    try { t=createTerms(JSON.parse(row.body)); } catch { fail("TERMS_INTEGRITY"); }
    if (!sameScope(t,s) || canonical(t)!==row.body || t.digest!==row.digest) fail("TERMS_INTEGRITY");
    return t;
  }
  function snapshot(s) {
    const value=readVerifiedSyntheticUsage(s);
    exact(value,["tenantId","period","currency","complete","events","observedAt"]);
    if (!sameScope(value,s) || value.complete!==true || !Array.isArray(value.events) || value.events.length>10000 || !validInstant(value.observedAt)) fail("INVALID_SYNTHETIC_SNAPSHOT");
    const terms=load(s), routes=new Set(terms.routes.map(r=>r.routeId)), seen=new Set();
    const events=value.events.map(e=>{
      exact(e,["tenantId","period","currency","eventId","kind","routeId","seconds"]);
      if (!sameScope(e,s) || e.kind!=="voice_seconds" || typeof e.eventId!=="string" || !/^[A-Za-z0-9:_-]{1,128}$/.test(e.eventId) ||
          seen.has(e.eventId) || !routes.has(e.routeId) || !Number.isSafeInteger(e.seconds) || e.seconds<=0) fail("INVALID_SYNTHETIC_EVENT");
      seen.add(e.eventId);
      return Object.freeze({tenantId:e.tenantId,period:e.period,currency:e.currency,eventId:e.eventId,kind:e.kind,routeId:e.routeId,seconds:e.seconds});
    }).sort((a,b)=>a.eventId<b.eventId?-1:a.eventId>b.eventId?1:0);
    return {terms,events,observedAt:value.observedAt,snapshotDigest:digest({tenantId:s.tenantId,period:s.period,currency:s.currency,events})};
  }
  function findReceipt(s, hash) {
    const row=db.prepare("SELECT body FROM offline_evaluation_receipts WHERE tenant=? AND period=? AND snapshot_digest=?").get(s.tenantId,s.period,hash);
    if (!row) return null;
    try { const parsed=JSON.parse(row.body); if (digest(parsed.payload)!==parsed.receiptDigest) fail("RECEIPT_INTEGRITY"); return Object.freeze(parsed); }
    catch(e) { if (e.message==="RECEIPT_INTEGRITY") throw e; fail("RECEIPT_INTEGRITY"); }
  }
  function recordReceipt(s, t, snap, quoteResult) {
    const prior=findReceipt(s,snap.snapshotDigest);
    if (prior) return prior;
    const sequence=db.prepare("SELECT COALESCE(MAX(sequence),0)+1 AS n FROM offline_evaluation_receipts WHERE tenant=? AND period=?").get(s.tenantId,s.period).n;
    const payload={tenantId:s.tenantId,period:s.period,currency:s.currency,sequence,snapshotDigest:snap.snapshotDigest,termsDigest:t.digest,observedAt:snap.observedAt,events:snap.events,quote:quoteResult,evaluationOnly:true};
    const receipt=Object.freeze({payload:Object.freeze(payload),receiptDigest:digest(payload)});
    db.prepare("INSERT INTO offline_evaluation_receipts VALUES(?,?,?,?,?,?)").run(s.tenantId,s.period,sequence,snap.snapshotDigest,t.digest,JSON.stringify(receipt));
    return receipt;
  }
  function quarantine(s, snap) {
    let inserted=0;
    for (const e of snap.events) {
      const prior=db.prepare("SELECT period,currency,route,seconds FROM offline_usage WHERE tenant=? AND event=?").get(s.tenantId,e.eventId);
      if (prior) {
        if (prior.period!==s.period || prior.currency!==s.currency || prior.route!==e.routeId || prior.seconds!==e.seconds) fail("USAGE_IDENTITY_CONFLICT");
        continue;
      }
      const quarantined=db.prepare("SELECT period,currency,route,seconds FROM offline_late_usage_quarantine WHERE tenant=? AND event=?").get(s.tenantId,e.eventId);
      if (quarantined) {
        if (quarantined.period!==s.period || quarantined.currency!==s.currency || quarantined.route!==e.routeId || quarantined.seconds!==e.seconds) fail("QUARANTINE_IDENTITY_CONFLICT");
        continue;
      }
      db.prepare("INSERT INTO offline_late_usage_quarantine VALUES(?,?,?,?,?,?,?,?)").run(s.tenantId,e.eventId,s.period,s.currency,e.routeId,e.seconds,snap.observedAt,"PERIOD_ALREADY_CLOSED");
      inserted++;
    }
    return Object.freeze({closed:true,quarantined:inserted,eventCount:snap.events.length,quote:null,entitlementsGranted:false,paymentAuthorized:false});
  }
  function reconcileOpen(s, snap) {
    const t=snap.terms, seen=new Set(), totals=new Map();
    let inserted=0;
    for (const e of snap.events) {
      seen.add(e.eventId);
      const prior=db.prepare("SELECT period,currency,route,seconds FROM offline_usage WHERE tenant=? AND event=?").get(s.tenantId,e.eventId);
      if (prior) {
        if (prior.period!==s.period || prior.currency!==s.currency || prior.route!==e.routeId || prior.seconds!==e.seconds) fail("USAGE_IDENTITY_CONFLICT");
      } else {
        db.prepare("INSERT INTO offline_usage VALUES(?,?,?,?,?,?)").run(s.tenantId,e.eventId,s.period,s.currency,e.routeId,e.seconds); inserted++;
      }
      const total=(totals.get(e.routeId)||0)+e.seconds;
      if (!Number.isSafeInteger(total)) fail("UNSAFE_USAGE_TOTAL");
      totals.set(e.routeId,total);
    }
    const prior=db.prepare("SELECT event FROM offline_usage WHERE tenant=? AND period=?").all(s.tenantId,s.period);
    if (prior.length!==seen.size || prior.some(r=>!seen.has(r.event))) fail("INCOMPLETE_OR_STALE_SNAPSHOT");
    const quoteResult=quote(t,{...s,routes:[...totals].map(([routeId,seconds])=>({routeId,seconds}))});
    const receipt=recordReceipt(s,t,snap,quoteResult);
    return Object.freeze({inserted,eventCount:seen.size,quote:quoteResult,receipt,closed:false,syntheticOnly:true});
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
  function reconcile(input) {
    const s=scope(input);
    return transaction(()=>{
      const snap=snapshot(s);
      const closure=db.prepare("SELECT currency,snapshot_digest,terms_digest,event_count,closed_at,body FROM offline_period_closures WHERE tenant=? AND period=?").get(s.tenantId,s.period);
      if (closure) {
        if (closure.currency!==s.currency || closure.terms_digest!==snap.terms.digest) fail("CLOSURE_INTEGRITY");
        if (closure.snapshot_digest===snap.snapshotDigest) {
          let body; try { body=JSON.parse(closure.body); } catch { fail("CLOSURE_INTEGRITY"); }
          if (digest(body.payload)!==body.closureDigest) fail("CLOSURE_INTEGRITY");
          return Object.freeze({closed:true,quarantined:0,eventCount:closure.event_count,closedAt:closure.closed_at,closure:body,receipt:findReceipt(s,snap.snapshotDigest),quote:null});
        }
        return quarantine(s,snap);
      }
      return reconcileOpen(s,snap);
    });
  }
  function closePeriod(input) {
    exact(input,["tenantId","period","currency","closedAt"]);
    if (!validInstant(input.closedAt)) fail("INVALID_CLOSURE_TIME");
    const s=scope({tenantId:input.tenantId,period:input.period,currency:input.currency});
    return transaction(()=>{
      const snap=snapshot(s), old=db.prepare("SELECT currency,snapshot_digest,terms_digest,event_count,closed_at,body FROM offline_period_closures WHERE tenant=? AND period=?").get(s.tenantId,s.period);
      if (old) {
        if (old.currency!==s.currency || old.terms_digest!==snap.terms.digest) fail("CLOSURE_INTEGRITY");
        if (old.snapshot_digest===snap.snapshotDigest) {
          let body; try { body=JSON.parse(old.body); } catch { fail("CLOSURE_INTEGRITY"); }
          if (digest(body.payload)!==body.closureDigest) fail("CLOSURE_INTEGRITY");
          return Object.freeze({inserted:false,closed:true,closure:body,receipt:findReceipt(s,snap.snapshotDigest)});
        }
        return quarantine(s,snap);
      }
      const evaluated=reconcileOpen(s,snap);
      const payload={tenantId:s.tenantId,period:s.period,currency:s.currency,termsDigest:snap.terms.digest,snapshotDigest:snap.snapshotDigest,eventCount:snap.events.length,closedAt:input.closedAt,receiptDigest:evaluated.receipt.receiptDigest,evaluationOnly:true};
      const closure=Object.freeze({payload:Object.freeze(payload),closureDigest:digest(payload)});
      db.prepare("INSERT INTO offline_period_closures VALUES(?,?,?,?,?,?,?,?)").run(s.tenantId,s.period,s.currency,snap.snapshotDigest,snap.terms.digest,snap.events.length,input.closedAt,JSON.stringify(closure));
      return Object.freeze({inserted:true,closed:true,closure,receipt:evaluated.receipt});
    });
  }
  function status(input) {
    const s=scope(input), closure=db.prepare("SELECT closed_at,snapshot_digest,event_count FROM offline_period_closures WHERE tenant=? AND period=? AND currency=?").get(s.tenantId,s.period,s.currency);
    const receiptCount=db.prepare("SELECT COUNT(*) AS n FROM offline_evaluation_receipts WHERE tenant=? AND period=?").get(s.tenantId,s.period).n;
    const quarantineCount=db.prepare("SELECT COUNT(*) AS n FROM offline_late_usage_quarantine WHERE tenant=? AND period=?").get(s.tenantId,s.period).n;
    return Object.freeze({closed:Boolean(closure),closedAt:closure?.closed_at||null,closureDigest:closure?.snapshot_digest||null,eventCount:closure?.event_count||null,receiptCount,quarantineCount});
  }
  return Object.freeze({register,reconcile,closePeriod,status,close:()=>db.close()});
}
module.exports={openOfflineStore};
