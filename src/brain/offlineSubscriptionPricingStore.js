"use strict";
// Isolated synthetic SQLite evidence only. Never mount in the ACA runtime.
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
function openOfflineStore({filename,fixtureOnly,readVerifiedSyntheticUsage}) {
  if (fixtureOnly !== true || typeof filename !== "string" || !filename || typeof readVerifiedSyntheticUsage !== "function") fail("FIXTURE_ONLY");
  const db=new DatabaseSync(filename);
  try {
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS offline_terms(tenant INTEGER NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL CHECK(currency IN ('CAD','USD')), body TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64), PRIMARY KEY(tenant,period), UNIQUE(tenant,period,currency)) STRICT;
      CREATE TABLE IF NOT EXISTS offline_usage(tenant INTEGER NOT NULL, event TEXT NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, route TEXT NOT NULL, seconds INTEGER NOT NULL CHECK(seconds>0), PRIMARY KEY(tenant,event), FOREIGN KEY(tenant,period,currency) REFERENCES offline_terms(tenant,period,currency)) STRICT;
      CREATE TRIGGER IF NOT EXISTS offline_terms_no_update BEFORE UPDATE ON offline_terms BEGIN SELECT RAISE(ABORT,'IMMUTABLE_TERMS'); END;
      CREATE TRIGGER IF NOT EXISTS offline_terms_no_delete BEFORE DELETE ON offline_terms BEGIN SELECT RAISE(ABORT,'IMMUTABLE_TERMS'); END;
      CREATE TRIGGER IF NOT EXISTS offline_usage_no_update BEFORE UPDATE ON offline_usage BEGIN SELECT RAISE(ABORT,'IMMUTABLE_USAGE'); END;
      CREATE TRIGGER IF NOT EXISTS offline_usage_no_delete BEFORE DELETE ON offline_usage BEGIN SELECT RAISE(ABORT,'IMMUTABLE_USAGE'); END;`);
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
  function reconcile(input) {
    const s=scope(input);
    return transaction(()=>{
      const t=load(s), snapshot=readVerifiedSyntheticUsage(s);
      exact(snapshot,["tenantId","period","currency","complete","events"]);
      if (!sameScope(snapshot,s) || snapshot.complete!==true || !Array.isArray(snapshot.events) || snapshot.events.length>10000) fail("INVALID_SYNTHETIC_SNAPSHOT");
      const routes=new Set(t.routes.map(r=>r.routeId)), seen=new Set(), totals=new Map();
      let inserted=0;
      for (const e of snapshot.events) {
        exact(e,["tenantId","period","currency","eventId","kind","routeId","seconds"]);
        if (!sameScope(e,s) || e.kind!=="voice_seconds" || typeof e.eventId!=="string" || !/^[A-Za-z0-9:_-]{1,128}$/.test(e.eventId) ||
            seen.has(e.eventId) || !routes.has(e.routeId) || !Number.isSafeInteger(e.seconds) || e.seconds<=0) fail("INVALID_SYNTHETIC_EVENT");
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
      const result=quote(t,{...s,routes:[...totals].map(([routeId,seconds])=>({routeId,seconds}))});
      return Object.freeze({inserted,eventCount:seen.size,quote:result,syntheticOnly:true});
    });
  }
  return Object.freeze({register,reconcile,close:()=>db.close()});
}
module.exports={openOfflineStore};
