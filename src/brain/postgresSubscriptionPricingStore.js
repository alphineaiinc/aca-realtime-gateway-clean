"use strict";
// Isolated synthetic PostgreSQL candidate only. Never mount in ACA runtime.
const { createHash } = require("node:crypto");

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
const fixtureSchema = "\n      CREATE TABLE offline_terms(tenant BIGINT NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL CHECK(currency IN ('CAD','USD')), body TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64), PRIMARY KEY(tenant,period), UNIQUE(tenant,period,currency));\n      CREATE TABLE offline_usage(tenant BIGINT NOT NULL, event TEXT NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, route TEXT NOT NULL, seconds BIGINT NOT NULL CHECK(seconds>0), PRIMARY KEY(tenant,event), FOREIGN KEY(tenant,period,currency) REFERENCES offline_terms(tenant,period,currency));\n      CREATE TABLE offline_evaluation_receipts(tenant BIGINT NOT NULL, period TEXT NOT NULL, sequence BIGINT NOT NULL CHECK(sequence>0), snapshot_digest TEXT NOT NULL CHECK(length(snapshot_digest)=64), terms_digest TEXT NOT NULL CHECK(length(terms_digest)=64), body TEXT NOT NULL, PRIMARY KEY(tenant,period,sequence), UNIQUE(tenant,period,snapshot_digest), FOREIGN KEY(tenant,period) REFERENCES offline_terms(tenant,period));\n      CREATE TABLE offline_period_closures(tenant BIGINT NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, snapshot_digest TEXT NOT NULL CHECK(length(snapshot_digest)=64), terms_digest TEXT NOT NULL CHECK(length(terms_digest)=64), event_count BIGINT NOT NULL CHECK(event_count>=0), closed_at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(tenant,period), FOREIGN KEY(tenant,period) REFERENCES offline_terms(tenant,period));\n      CREATE TABLE offline_late_usage_quarantine(tenant BIGINT NOT NULL, event TEXT NOT NULL, period TEXT NOT NULL, currency TEXT NOT NULL, route TEXT NOT NULL, seconds BIGINT NOT NULL CHECK(seconds>0), observed_at TEXT NOT NULL, reason TEXT NOT NULL CHECK(reason='PERIOD_ALREADY_CLOSED'), PRIMARY KEY(tenant,event), FOREIGN KEY(tenant,period) REFERENCES offline_terms(tenant,period));\n      CREATE FUNCTION offline_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'IMMUTABLE_ROW'; END; $$;\nCREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE OR TRUNCATE ON offline_terms FOR EACH STATEMENT EXECUTE FUNCTION offline_immutable();\nCREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE OR TRUNCATE ON offline_usage FOR EACH STATEMENT EXECUTE FUNCTION offline_immutable();\nCREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE OR TRUNCATE ON offline_evaluation_receipts FOR EACH STATEMENT EXECUTE FUNCTION offline_immutable();\nCREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE OR TRUNCATE ON offline_period_closures FOR EACH STATEMENT EXECUTE FUNCTION offline_immutable();\nCREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE OR TRUNCATE ON offline_late_usage_quarantine FOR EACH STATEMENT EXECUTE FUNCTION offline_immutable();";
function openPostgresStore({pool, schema, fixtureOnly, readVerifiedSyntheticUsage}) {
  if (fixtureOnly !== true || !pool || typeof pool.connect !== "function" || !/^aca_fixture_[a-f0-9]{24}$/.test(schema) || typeof readVerifiedSyntheticUsage !== "function") fail("FIXTURE_ONLY");
  async function transaction(s, fn) {
    const client=await pool.connect();
    let discard=false;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query("SET LOCAL statement_timeout = '5s'");
      await client.query("SET LOCAL lock_timeout = '3s'");
      await client.query('SET LOCAL search_path TO pg_catalog, "'+schema+'", pg_temp');
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)",[s.tenantId]);
      const db={prepare(sql){let i=0;const q=sql.replace(/\?/g,()=>"$"+(++i));async function rows(args){const r=await client.query(q,args);return r.rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>{if(["seconds","sequence","event_count","n"].includes(k)){const n=Number(v);if(!Number.isSafeInteger(n))fail("UNSAFE_DB_INTEGER");return [k,n]}return [k,v]})))}return {get:async(...args)=>(await rows(args))[0],all:async(...args)=>rows(args),run:async(...args)=>{await client.query(q,args)}}}};
      const result=await fn(db);
      await client.query("COMMIT");return result;
    } catch(e) {try{await client.query("ROLLBACK")}catch{discard=true}throw e}
    finally{client.release(discard)}
  }
  async function load(db, s) {
    const row=(await db.prepare("SELECT currency,body,digest FROM offline_terms WHERE tenant=? AND period=?").get(s.tenantId,s.period));
    if (!row || row.currency!==s.currency) fail("TERMS_NOT_FOUND");
    let t;
    try { t=createTerms(JSON.parse(row.body)); } catch { fail("TERMS_INTEGRITY"); }
    if (!sameScope(t,s) || canonical(t)!==row.body || t.digest!==row.digest) fail("TERMS_INTEGRITY");
    return t;
  }
  async function snapshot(db, s) {
    const terms=await load(db,s);
    const value=readVerifiedSyntheticUsage(s);
    exact(value,["tenantId","period","currency","complete","events","observedAt"]);
    if (!sameScope(value,s) || value.complete!==true || !Array.isArray(value.events) || value.events.length>10000 || !validInstant(value.observedAt)) fail("INVALID_SYNTHETIC_SNAPSHOT");
    const routes=new Set(terms.routes.map(r=>r.routeId)), seen=new Set();
    const events=value.events.map(e=>{
      exact(e,["tenantId","period","currency","eventId","kind","routeId","seconds"]);
      if (!sameScope(e,s) || e.kind!=="voice_seconds" || typeof e.eventId!=="string" || !/^[A-Za-z0-9:_-]{1,128}$/.test(e.eventId) ||
          seen.has(e.eventId) || !routes.has(e.routeId) || !Number.isSafeInteger(e.seconds) || e.seconds<=0) fail("INVALID_SYNTHETIC_EVENT");
      seen.add(e.eventId);
      return Object.freeze({tenantId:e.tenantId,period:e.period,currency:e.currency,eventId:e.eventId,kind:e.kind,routeId:e.routeId,seconds:e.seconds});
    }).sort((a,b)=>a.eventId<b.eventId?-1:a.eventId>b.eventId?1:0);
    return {terms,events,observedAt:value.observedAt,snapshotDigest:digest({tenantId:s.tenantId,period:s.period,currency:s.currency,events})};
  }
  async function findReceipt(db, s, hash) {
    const row=(await db.prepare("SELECT body,sequence,terms_digest FROM offline_evaluation_receipts WHERE tenant=? AND period=? AND snapshot_digest=?").get(s.tenantId,s.period,hash));
    if (!row) return null;
    try { const parsed=JSON.parse(row.body); const p=parsed.payload; if (digest(p)!==parsed.receiptDigest || !sameScope(p,s) || p.sequence!==row.sequence || p.termsDigest!==row.terms_digest || p.snapshotDigest!==hash || p.evaluationOnly!==true || !Array.isArray(p.events) || digest({tenantId:s.tenantId,period:s.period,currency:s.currency,events:p.events})!==hash) fail("RECEIPT_INTEGRITY"); return Object.freeze(parsed); }
    catch(e) { if (e.message==="RECEIPT_INTEGRITY") throw e; fail("RECEIPT_INTEGRITY"); }
  }
  async function recordReceipt(db, s, t, snap, quoteResult) {
    const prior=await findReceipt(db, s,snap.snapshotDigest);
    if (prior) return prior;
    const sequence=(await db.prepare("SELECT COALESCE(MAX(sequence),0)+1 AS n FROM offline_evaluation_receipts WHERE tenant=? AND period=?").get(s.tenantId,s.period)).n;
    const payload={tenantId:s.tenantId,period:s.period,currency:s.currency,sequence,snapshotDigest:snap.snapshotDigest,termsDigest:t.digest,observedAt:snap.observedAt,events:snap.events,quote:quoteResult,evaluationOnly:true};
    const receipt=Object.freeze({payload:Object.freeze(payload),receiptDigest:digest(payload)});
    (await db.prepare("INSERT INTO offline_evaluation_receipts VALUES(?,?,?,?,?,?)").run(s.tenantId,s.period,sequence,snap.snapshotDigest,t.digest,JSON.stringify(receipt)));
    return receipt;
  }
  async function quarantine(db, s, snap) {
    let inserted=0;
    for (const e of snap.events) {
      const prior=(await db.prepare("SELECT period,currency,route,seconds FROM offline_usage WHERE tenant=? AND event=?").get(s.tenantId,e.eventId));
      if (prior) {
        if (prior.period!==s.period || prior.currency!==s.currency || prior.route!==e.routeId || prior.seconds!==e.seconds) fail("USAGE_IDENTITY_CONFLICT");
        continue;
      }
      const quarantined=(await db.prepare("SELECT period,currency,route,seconds FROM offline_late_usage_quarantine WHERE tenant=? AND event=?").get(s.tenantId,e.eventId));
      if (quarantined) {
        if (quarantined.period!==s.period || quarantined.currency!==s.currency || quarantined.route!==e.routeId || quarantined.seconds!==e.seconds) fail("QUARANTINE_IDENTITY_CONFLICT");
        continue;
      }
      (await db.prepare("INSERT INTO offline_late_usage_quarantine VALUES(?,?,?,?,?,?,?,?)").run(s.tenantId,e.eventId,s.period,s.currency,e.routeId,e.seconds,snap.observedAt,"PERIOD_ALREADY_CLOSED"));
      inserted++;
    }
    return Object.freeze({closed:true,quarantined:inserted,eventCount:snap.events.length,quote:null,entitlementsGranted:false,paymentAuthorized:false});
  }
  async function reconcileOpen(db, s, snap) {
    const t=snap.terms, seen=new Set(), totals=new Map();
    let inserted=0;
    for (const e of snap.events) {
      seen.add(e.eventId);
      const q=await db.prepare("SELECT event FROM offline_late_usage_quarantine WHERE tenant=? AND event=?").get(s.tenantId,e.eventId);
      if(q) fail("QUARANTINE_IDENTITY_CONFLICT");
      const prior=(await db.prepare("SELECT period,currency,route,seconds FROM offline_usage WHERE tenant=? AND event=?").get(s.tenantId,e.eventId));
      if (prior) {
        if (prior.period!==s.period || prior.currency!==s.currency || prior.route!==e.routeId || prior.seconds!==e.seconds) fail("USAGE_IDENTITY_CONFLICT");
      } else {
        (await db.prepare("INSERT INTO offline_usage VALUES(?,?,?,?,?,?)").run(s.tenantId,e.eventId,s.period,s.currency,e.routeId,e.seconds)); inserted++;
      }
      const total=(totals.get(e.routeId)||0)+e.seconds;
      if (!Number.isSafeInteger(total)) fail("UNSAFE_USAGE_TOTAL");
      totals.set(e.routeId,total);
    }
    const prior=(await db.prepare("SELECT event FROM offline_usage WHERE tenant=? AND period=?").all(s.tenantId,s.period));
    if (prior.length!==seen.size || prior.some(r=>!seen.has(r.event))) fail("INCOMPLETE_OR_STALE_SNAPSHOT");
    const quoteResult=quote(t,{...s,routes:[...totals].map(([routeId,seconds])=>({routeId,seconds}))});
    const receipt=await recordReceipt(db, s,t,snap,quoteResult);
    return Object.freeze({inserted,eventCount:seen.size,quote:quoteResult,receipt,closed:false,syntheticOnly:true});
  }
  function register(input) {
    const t=createTerms(input), s=scope({tenantId:t.tenantId,period:t.period,currency:t.currency});
    return transaction(s,async db=>{
      const old=(await db.prepare("SELECT currency FROM offline_terms WHERE tenant=? AND period=?").get(s.tenantId,s.period));
      if (old) {
        if (old.currency!==s.currency || (await load(db, s)).digest!==t.digest) fail("PERIOD_TERMS_CONFLICT");
        return Object.freeze({inserted:false,digest:t.digest});
      }
      (await db.prepare("INSERT INTO offline_terms VALUES(?,?,?,?,?)").run(s.tenantId,s.period,s.currency,canonical(t),t.digest));
      return Object.freeze({inserted:true,digest:t.digest});
    });
  }
  async function validateClosure(db,s,row,termsDigest) {
    try {
      const body=JSON.parse(row.body), p=body.payload;
      const receipt=await findReceipt(db,s,row.snapshot_digest);
      if (!sameScope(p,s) || row.currency!==s.currency || row.terms_digest!==termsDigest ||
          p.termsDigest!==termsDigest || p.snapshotDigest!==row.snapshot_digest ||
          p.eventCount!==row.event_count || p.closedAt!==row.closed_at ||
          p.evaluationOnly!==true || digest(p)!==body.closureDigest || !receipt ||
          receipt.receiptDigest!==p.receiptDigest || receipt.payload.termsDigest!==termsDigest ||
          receipt.payload.events.length!==p.eventCount) fail("CLOSURE_INTEGRITY");
      return {body,receipt};
    } catch(e) { fail("CLOSURE_INTEGRITY"); }
  }
  function reconcile(input) {
    const s=scope(input);
    return transaction(s,async db=>{
      const snap=await snapshot(db, s);
      const closure=(await db.prepare("SELECT currency,snapshot_digest,terms_digest,event_count,closed_at,body FROM offline_period_closures WHERE tenant=? AND period=?").get(s.tenantId,s.period));
      if (closure) {
        const {body,receipt}=await validateClosure(db,s,closure,snap.terms.digest);
        if (closure.snapshot_digest===snap.snapshotDigest) {
          return Object.freeze({closed:true,quarantined:0,eventCount:closure.event_count,closedAt:closure.closed_at,closure:body,receipt,quote:null});
        }
        return await quarantine(db, s,snap);
      }
      return await reconcileOpen(db, s,snap);
    });
  }
  function closePeriod(input) {
    exact(input,["tenantId","period","currency","closedAt"]);
    if (!validInstant(input.closedAt)) fail("INVALID_CLOSURE_TIME");
    const s=scope({tenantId:input.tenantId,period:input.period,currency:input.currency});
    return transaction(s,async db=>{
      const snap=await snapshot(db, s), old=(await db.prepare("SELECT currency,snapshot_digest,terms_digest,event_count,closed_at,body FROM offline_period_closures WHERE tenant=? AND period=?").get(s.tenantId,s.period));
      if (old) {
        const {body,receipt}=await validateClosure(db,s,old,snap.terms.digest);
        if (old.snapshot_digest===snap.snapshotDigest) {
          return Object.freeze({inserted:false,closed:true,closure:body,receipt});
        }
        return await quarantine(db, s,snap);
      }
      const evaluated=await reconcileOpen(db, s,snap);
      const payload={tenantId:s.tenantId,period:s.period,currency:s.currency,termsDigest:snap.terms.digest,snapshotDigest:snap.snapshotDigest,eventCount:snap.events.length,closedAt:input.closedAt,receiptDigest:evaluated.receipt.receiptDigest,evaluationOnly:true};
      const closure=Object.freeze({payload:Object.freeze(payload),closureDigest:digest(payload)});
      (await db.prepare("INSERT INTO offline_period_closures VALUES(?,?,?,?,?,?,?,?)").run(s.tenantId,s.period,s.currency,snap.snapshotDigest,snap.terms.digest,snap.events.length,input.closedAt,JSON.stringify(closure)));
      return Object.freeze({inserted:true,closed:true,closure,receipt:evaluated.receipt});
    });
  }
  function status(input) {
    const s=scope(input); return transaction(s,async db=>{ const terms=await load(db,s); const closure=(await db.prepare("SELECT currency,terms_digest,body,closed_at,snapshot_digest,event_count FROM offline_period_closures WHERE tenant=? AND period=? AND currency=?").get(s.tenantId,s.period,s.currency));
    const validated=closure ? await validateClosure(db,s,closure,terms.digest) : null;
    const receiptCount=(await db.prepare("SELECT COUNT(*) AS n FROM offline_evaluation_receipts WHERE tenant=? AND period=?").get(s.tenantId,s.period)).n;
    const quarantineCount=(await db.prepare("SELECT COUNT(*) AS n FROM offline_late_usage_quarantine WHERE tenant=? AND period=?").get(s.tenantId,s.period)).n;
    return Object.freeze({closed:Boolean(closure),closedAt:closure?.closed_at||null,closureDigest:validated?.body.closureDigest||null,eventCount:closure?.event_count??null,receiptCount,quarantineCount}); });
  }
  function readEvidence(input) {
    const s=scope(input);
    return transaction(s,async db=>{
      const terms=await load(db,s);
      const row=await db.prepare("SELECT currency,terms_digest,body,closed_at,snapshot_digest,event_count FROM offline_period_closures WHERE tenant=? AND period=?").get(s.tenantId,s.period);
      const identity={tenantId:terms.tenantId,period:terms.period,currency:terms.currency};
      if(!row) return Object.freeze({...identity,evaluationOnly:true,closed:false,closure:null,receipt:null});
      const {body,receipt}=await validateClosure(db,s,row,terms.digest);
      return Object.freeze({...identity,evaluationOnly:true,closed:true,closure:body,receipt});
    });
  }
  return Object.freeze({register,reconcile,closePeriod,status,readEvidence});
}
module.exports={openPostgresStore,fixtureSchema};
