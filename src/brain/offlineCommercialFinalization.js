"use strict";
// Fixture-only evidence. No settlement, payment, adjustment posting or live authority.
const {createHash}=require("node:crypto");
const fail=code=>{throw Error(code)};
const hash=body=>createHash("sha256").update(body).digest("hex");
const digest=d=>typeof d==="string"&&/^[a-f0-9]{64}$/.test(d);
const id=x=>typeof x==="string"&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
function exact(o,keys){if(!o||Object.getPrototypeOf(o)!==Object.prototype||Reflect.ownKeys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)||!Object.hasOwn(Object.getOwnPropertyDescriptor(o,k),"value")))fail("INVALID_FINALIZATION_SHAPE")}
const fields=["tenantId","period","currency"], same=(a,b)=>fields.every(k=>a[k]===b[k]);
function instant(x){if(typeof x!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString()!==x)fail("INVALID_AUTHORITATIVE_TIME");return x}
function bounds(s){const start=s.period+"-01T00:00:00.000Z", next=new Date(start);next.setUTCMonth(next.getUTCMonth()+1);return {start,cutoff:instant(next.toISOString())}}
function inPeriod(s,x){const time=instant(x),{start,cutoff}=bounds(s);if(time<start||time>=cutoff)fail("USAGE_OUTSIDE_PERIOD");return time}
function packet(s,p){
  exact(p,[...fields,"complete","observedThrough","events"]);
  if(!same(s,p)||p.complete!==true||!Array.isArray(p.events)||p.events.length>10000)fail("INVALID_FINALIZATION_SNAPSHOT");
  const observedThrough=instant(p.observedThrough),{cutoff}=bounds(s);
  if(observedThrough<cutoff)fail("CUTOFF_NOT_REACHED");
  const seen=new Set(),events=Array.from(p.events,e=>{
    exact(e,[...fields,"eventId","kind","routeId","seconds","occurredAt"]);
    if(!same(s,e)||!id(e.eventId)||seen.has(e.eventId)||e.kind!=="voice_seconds"||typeof e.routeId!=="string"||!Number.isSafeInteger(e.seconds)||e.seconds<=0)fail("INVALID_FINALIZATION_EVENT");
    seen.add(e.eventId);return {eventId:e.eventId,routeId:e.routeId,seconds:e.seconds,occurredAt:inPeriod(s,e.occurredAt)};
  }).sort((a,b)=>a.eventId<b.eventId?-1:a.eventId>b.eventId?1:0);
  return {cutoff,observedThrough,events};
}
const untimed=e=>({eventId:e.eventId,routeId:e.routeId,seconds:e.seconds});
function installFinalization(db,{scope,transaction,load,closure,closedEvaluation,rows,readReceipt,reconcileLocked,readVerifiedSyntheticFinalization,readVerifiedSyntheticAdjudication}){
  db.exec(`CREATE TABLE IF NOT EXISTS offline_finalizations(tenant INTEGER NOT NULL,period TEXT NOT NULL,currency TEXT NOT NULL,receipt TEXT NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(tenant,period),FOREIGN KEY(tenant,period,currency,receipt) REFERENCES offline_receipts(tenant,period,currency,digest)) STRICT;
    CREATE TABLE IF NOT EXISTS offline_adjudications(tenant INTEGER NOT NULL,event TEXT NOT NULL,period TEXT NOT NULL,currency TEXT NOT NULL,decision TEXT NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(tenant,event),UNIQUE(tenant,decision),FOREIGN KEY(tenant,event) REFERENCES offline_late_usage(tenant,event),FOREIGN KEY(tenant,period) REFERENCES offline_finalizations(tenant,period)) STRICT;
    CREATE TRIGGER IF NOT EXISTS offline_finalization_guard BEFORE INSERT ON offline_finalizations WHEN NOT EXISTS(SELECT 1 FROM offline_closures WHERE tenant=NEW.tenant AND period=NEW.period AND currency=NEW.currency AND digest=NEW.receipt) BEGIN SELECT RAISE(ABORT,'FINALIZATION_REQUIRES_CLOSURE'); END;
    CREATE TRIGGER IF NOT EXISTS offline_adjudication_guard BEFORE INSERT ON offline_adjudications WHEN NOT EXISTS(SELECT 1 FROM offline_late_usage WHERE tenant=NEW.tenant AND event=NEW.event AND period=NEW.period AND currency=NEW.currency) OR NOT EXISTS(SELECT 1 FROM offline_finalizations WHERE tenant=NEW.tenant AND period=NEW.period AND currency=NEW.currency) BEGIN SELECT RAISE(ABORT,'ADJUDICATION_SCOPE'); END;`);
  for(const [table,key] of [["offline_finalizations","tenant=NEW.tenant AND period=NEW.period"],["offline_adjudications","tenant=NEW.tenant AND (event=NEW.event OR decision=NEW.decision)"]]){
    for(const op of ["UPDATE","DELETE"])db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT,'IMMUTABLE_FINALIZATION_EVIDENCE'); END;`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_replace BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${key}) BEGIN SELECT RAISE(ABORT,'IMMUTABLE_FINALIZATION_EVIDENCE'); END;`);
  }
  const args=s=>[s.tenantId,s.period,s.currency];
  const stored=s=>db.prepare("SELECT currency,receipt,digest,body FROM offline_finalizations WHERE tenant=? AND period=?").get(s.tenantId,s.period);
  const bodyFor=(s,receipt,p)=>JSON.stringify({version:1,...s,receiptDigest:receipt,cutoff:p.cutoff,observedThrough:p.observedThrough,events:p.events,syntheticOnly:true,paymentAuthorized:false});
  function verifyStored(s,t,c){
    const row=stored(s);if(!row)return null;
    try{
      if(!c||row.currency!==s.currency||row.receipt!==c.digest||!digest(row.digest)||hash(row.body)!==row.digest)fail("FINALIZATION_INTEGRITY");
      closedEvaluation(s,t,c);
      const x=JSON.parse(row.body),p=packet(s,{...s,complete:true,observedThrough:x.observedThrough,events:x.events.map(e=>({...s,kind:"voice_seconds",...e}))});
      if(bodyFor(s,c.digest,p)!==row.body||JSON.stringify(p.events.map(untimed))!==JSON.stringify(rows("offline_usage",s)))fail("FINALIZATION_INTEGRITY");
      return row;
    }catch{fail("FINALIZATION_INTEGRITY")}
  }
  function finalizePeriod(input,expectedDigest){
    const s=scope(input);if(!digest(expectedDigest))fail("INVALID_RECEIPT_DIGEST");
    if(typeof readVerifiedSyntheticFinalization!=="function")fail("FINALIZATION_AUTHORITY_REQUIRED");
    return transaction(()=>{
      const t=load(s),c=closure(s),old=verifyStored(s,t,c);
      if(old){if(old.receipt!==expectedDigest)fail("FINALIZATION_RECEIPT_CONFLICT");return Object.freeze({inserted:false,finalizationDigest:old.digest,receiptDigest:old.receipt,syntheticOnly:true,paymentAuthorized:false})}
      if(c)fail("LEGACY_CLOSURE_NOT_FINALIZABLE");
      readReceipt(s,t,expectedDigest);
      const p=packet(s,readVerifiedSyntheticFinalization(s));
      const current=reconcileLocked(s,t,{...s,complete:true,events:p.events.map(e=>({...s,kind:"voice_seconds",...untimed(e)}))});
      if(current.receiptDigest!==expectedDigest||current.inserted!==0)fail("STALE_FINALIZATION_RECEIPT");
      db.prepare("INSERT INTO offline_closures VALUES(?,?,?,?)").run(...args(s),expectedDigest);
      const body=bodyFor(s,expectedDigest,p),d=hash(body);
      db.prepare("INSERT INTO offline_finalizations VALUES(?,?,?,?,?,?)").run(...args(s),expectedDigest,d,body);
      return Object.freeze({inserted:true,finalizationDigest:d,receiptDigest:expectedDigest,syntheticOnly:true,paymentAuthorized:false});
    });
  }
  function decisionBody(s,f,e,p){
    exact(p,[...fields,"eventId","routeId","seconds","occurredAt","decisionId","disposition","finalizationDigest"]);
    if(!same(s,p)||p.eventId!==e.eventId||p.routeId!==e.routeId||p.seconds!==e.seconds||!id(p.decisionId)||p.finalizationDigest!==f.digest||!["excluded","eligible_for_review"].includes(p.disposition))fail("INVALID_ADJUDICATION_EVIDENCE");
    return JSON.stringify({version:1,...s,...untimed(e),occurredAt:inPeriod(s,p.occurredAt),decisionId:p.decisionId,disposition:p.disposition,finalizationDigest:f.digest,receiptDigest:f.receipt,syntheticOnly:true,adjustmentPosted:false,paymentAuthorized:false});
  }
  function adjudicateLateUsage(input,eventId){
    const s=scope(input);if(!id(eventId)||typeof readVerifiedSyntheticAdjudication!=="function")fail("ADJUDICATION_AUTHORITY_REQUIRED");
    return transaction(()=>{
      const f=verifyStored(s,load(s),closure(s));if(!f)fail("FINALIZATION_REQUIRED");
      const e=rows("offline_late_usage",s).find(r=>r.eventId===eventId);if(!e)fail("LATE_USAGE_NOT_FOUND");
      const body=decisionBody(s,f,e,readVerifiedSyntheticAdjudication(s,eventId)),d=hash(body),p=JSON.parse(body);
      const old=db.prepare("SELECT period,currency,decision,digest,body FROM offline_adjudications WHERE tenant=? AND event=?").get(s.tenantId,eventId);
      if(old){if(old.period!==s.period||old.currency!==s.currency||old.decision!==p.decisionId||old.digest!==d||old.body!==body)fail("ADJUDICATION_CONFLICT_OR_INTEGRITY");return Object.freeze({inserted:false,adjudicationDigest:d,adjustmentPosted:false,paymentAuthorized:false})}
      if(db.prepare("SELECT 1 FROM offline_adjudications WHERE tenant=? AND decision=?").get(s.tenantId,p.decisionId))fail("DUPLICATE_ADJUSTMENT_DECISION");
      db.prepare("INSERT INTO offline_adjudications VALUES(?,?,?,?,?,?,?)").run(s.tenantId,eventId,s.period,s.currency,p.decisionId,d,body);
      return Object.freeze({inserted:true,adjudicationDigest:d,adjustmentPosted:false,paymentAuthorized:false});
    });
  }
  function verifyAdjudication(s,f,eventId){
    const e=rows("offline_late_usage",s).find(r=>r.eventId===eventId);
    const row=db.prepare("SELECT period,currency,decision,digest,body FROM offline_adjudications WHERE tenant=? AND event=?").get(s.tenantId,eventId);
    if(!e||!row)fail("ADJUDICATION_NOT_FOUND");
    try{
      const p=JSON.parse(row.body),body=decisionBody(s,f,e,{...s,eventId,routeId:p.routeId,seconds:p.seconds,occurredAt:p.occurredAt,decisionId:p.decisionId,disposition:p.disposition,finalizationDigest:p.finalizationDigest});
      if(row.period!==s.period||row.currency!==s.currency||row.decision!==p.decisionId||row.body!==body||row.digest!==hash(body))fail("ADJUDICATION_INTEGRITY");
      return {digest:row.digest,disposition:p.disposition};
    }catch{fail("ADJUDICATION_INTEGRITY")}
  }
  return {finalizePeriod,adjudicateLateUsage,verifyStored,verifyAdjudication};
}
module.exports={installFinalization};
