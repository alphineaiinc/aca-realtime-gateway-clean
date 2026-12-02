"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {mkdtempSync,rmSync}=require("node:fs"),{tmpdir}=require("node:os"),{join}=require("node:path"),{DatabaseSync}=require("node:sqlite");
const {openOfflineStore}=require("../src/brain/offlineSubscriptionPricingStore");
const s={tenantId:7,period:"2026-12",currency:"CAD"}, at="2026-12-31T23:59:59.999Z",cutoff="2027-01-01T00:00:00.000Z";
const terms=(q=s)=>({...q,baseMinor:19900,includedMinutes:400,overageMinorPerMinute:35,fixedCostMinor:1000,paymentBps:400,resellerBps:1000,targetMarginBps:4000,routes:[{routeId:"STANDARD",currency:q.currency,allInCostMinorPerMinute:15}]});
const event=(eventId,q=s)=>({...q,eventId,kind:"voice_seconds",routeId:"STANDARD",seconds:60});
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),"aca-final-")),filename=join(dir,"synthetic.sqlite");let events=[],override={},decision={},store;
  const options={filename,fixtureOnly:true,readVerifiedSyntheticUsage:q=>({...q,complete:true,events}),readVerifiedSyntheticFinalization:q=>({...q,complete:true,observedThrough:cutoff,events:events.map(e=>({...e,occurredAt:at})),...override}),readVerifiedSyntheticAdjudication:(q,eventId)=>({...q,eventId,routeId:"STANDARD",seconds:60,occurredAt:at,decisionId:"D-1",disposition:"eligible_for_review",...decision})};
  store=openOfflineStore(options);store.register(terms());t.after(()=>{try{store.close()}catch{}rmSync(dir,{recursive:true,force:true})});
  return {filename,get store(){return store},set:e=>events=e,override:o=>override=o,decision:d=>decision=d,restart:()=>{store.close();store=openOfflineStore(options)},sql:fn=>{const db=new DatabaseSync(filename);try{return fn(db)}finally{db.close()}}};
}
function finish(f){f.set([event("a")]);const a=f.store.reconcile(s),b=f.store.finalizePeriod(s,a.receiptDigest);return {...a,...b}}
function late(f){const a=finish(f);f.set([event("a"),event("late"),event("late2")]);f.store.reconcile(s);f.decision({finalizationDigest:a.finalizationDigest});return a}
test("cutoff is derived from scope and exact boundary is eligible; replay survives restart",t=>{
  const f=fixture(t);f.set([event("a")]);const a=f.store.reconcile(s);f.override({observedThrough:at});assert.throws(()=>f.store.finalizePeriod(s,a.receiptDigest),/CUTOFF_NOT_REACHED/);
  assert.throws(()=>f.store.closePeriod(s,a.receiptDigest),/USE_AUTHORITATIVE_FINALIZATION/);f.override({});const b=f.store.finalizePeriod(s,a.receiptDigest);assert.equal(b.inserted,true);assert.equal(b.paymentAuthorized,false);
  const row=f.sql(db=>db.prepare("SELECT body FROM offline_finalizations").get());assert.equal(JSON.parse(row.body).cutoff,cutoff);assert.equal(JSON.parse(row.body).events[0].occurredAt,at);
  f.restart();assert.deepEqual(f.store.finalizePeriod(s,a.receiptDigest),{...b,inserted:false});assert.throws(()=>f.store.finalizePeriod(s,"0".repeat(64)),/FINALIZATION_RECEIPT_CONFLICT/);
});
test("invalid timestamps, event at exclusive cutoff, and incomplete or wrong-scope evidence fail closed",t=>{
  const f=fixture(t);f.set([event("a")]);const a=f.store.reconcile(s);
  for(const override of [{observedThrough:"2027-01-01"},{observedThrough:"2027-02-30T00:00:00.000Z"},{complete:false},{currency:"USD"},{events:[{...event("a"),occurredAt:cutoff}]},{events:[{...event("a"),occurredAt:"2026-11-30T23:59:59.999Z"}]}]){f.override(override);assert.throws(()=>f.store.finalizePeriod(s,a.receiptDigest));}
  assert.equal(f.sql(db=>db.prepare("SELECT count(*) n FROM offline_closures").get().n),0);f.override({});assert.equal(f.store.finalizePeriod(s,a.receiptDigest).inserted,true);
});
test("new or omitted authoritative usage cannot finalize stale evaluation; pending insert rolls back",t=>{
  const f=fixture(t);f.set([event("a")]);const a=f.store.reconcile(s);f.set([event("a"),event("b")]);assert.throws(()=>f.store.finalizePeriod(s,a.receiptDigest),/STALE_FINALIZATION_RECEIPT/);
  assert.equal(f.sql(db=>db.prepare("SELECT count(*) n FROM offline_usage").get().n),1);f.set([]);assert.throws(()=>f.store.finalizePeriod(s,a.receiptDigest),/INCOMPLETE_OR_STALE_SNAPSHOT/);
  f.set([event("a"),event("b")]);const b=f.store.reconcile(s);assert.equal(f.store.finalizePeriod(s,b.receiptDigest).inserted,true);
});
test("legacy closure cannot be elevated to authoritative finalization or adjudication",t=>{
  const f=fixture(t);f.set([event("a")]);const a=f.store.reconcile(s),old=openOfflineStore({filename:f.filename,fixtureOnly:true,readVerifiedSyntheticUsage:q=>({...q,complete:true,events:[event("a")]})});try{assert.throws(()=>old.finalizePeriod(s,a.receiptDigest),/FINALIZATION_AUTHORITY_REQUIRED/);old.closePeriod(s,a.receiptDigest)}finally{old.close()}
  assert.throws(()=>f.store.finalizePeriod(s,a.receiptDigest),/LEGACY_CLOSURE_NOT_FINALIZABLE/);assert.throws(()=>f.store.adjudicateLateUsage(s,"a"),/FINALIZATION_REQUIRED/);
});
test("immutable late decision binds exact finalization, source identity and scope; no adjustment posted",t=>{
  const f=fixture(t),a=late(f);const b=f.store.adjudicateLateUsage(s,"late");assert.equal(b.inserted,true);assert.equal(b.adjustmentPosted,false);assert.equal(b.paymentAuthorized,false);
  const row=f.sql(db=>db.prepare("SELECT body FROM offline_adjudications").get());const p=JSON.parse(row.body);assert.equal(p.finalizationDigest,a.finalizationDigest);assert.equal(p.receiptDigest,a.receiptDigest);assert.equal(p.eventId,"late");assert.equal(p.seconds,60);
  f.restart();assert.deepEqual(f.store.adjudicateLateUsage(s,"late"),{...b,inserted:false});assert.equal(f.store.reconcile(s).receiptDigest,a.receiptDigest);
});
test("duplicate decision across late identities and changed decision for same identity denied",t=>{
  const f=fixture(t),a=late(f);f.store.adjudicateLateUsage(s,"late");assert.throws(()=>f.store.adjudicateLateUsage(s,"late2"),/DUPLICATE_ADJUSTMENT_DECISION/);
  f.decision({finalizationDigest:a.finalizationDigest,decisionId:"D-2",disposition:"excluded"});assert.throws(()=>f.store.adjudicateLateUsage(s,"late"),/ADJUDICATION_CONFLICT_OR_INTEGRITY/);assert.equal(f.store.adjudicateLateUsage(s,"late2").inserted,true);
});
test("wrong scope, time, finalization, usage, disposition and nonexistent late identity cannot adjudicate",t=>{
  const f=fixture(t),a=late(f);for(const bad of [{tenantId:8},{occurredAt:cutoff},{finalizationDigest:"0".repeat(64)},{seconds:61},{routeId:"OTHER"},{disposition:"pay"},{eventId:"late2"}]){f.decision({finalizationDigest:a.finalizationDigest,...bad});assert.throws(()=>f.store.adjudicateLateUsage(s,"late"));}
  f.decision({finalizationDigest:a.finalizationDigest});assert.throws(()=>f.store.adjudicateLateUsage(s,"a"),/LATE_USAGE_NOT_FOUND/);assert.equal(f.sql(db=>db.prepare("SELECT count(*) n FROM offline_adjudications").get().n),0);
});
test("new evidence tables reject update/delete/replace without recursive triggers",t=>{
  const f=fixture(t);late(f);f.store.adjudicateLateUsage(s,"late");f.sql(db=>{db.exec("PRAGMA recursive_triggers=OFF");for(const table of ["offline_finalizations","offline_adjudications"])for(const cmd of ["UPDATE "+table+" SET body='{}'","DELETE FROM "+table,"INSERT OR REPLACE INTO "+table+" SELECT * FROM "+table])assert.throws(()=>db.exec(cmd),/IMMUTABLE_FINALIZATION_EVIDENCE/)});
});
test("tampered finalization blocks reconcile and adjudication; tampered decision cannot replay",t=>{
  const f=fixture(t);late(f);f.store.adjudicateLateUsage(s,"late");f.sql(db=>db.exec("DROP TRIGGER offline_adjudications_no_update; UPDATE offline_adjudications SET body='{}'"));assert.throws(()=>f.store.adjudicateLateUsage(s,"late"),/ADJUDICATION_CONFLICT_OR_INTEGRITY/);
  f.sql(db=>db.exec("DROP TRIGGER offline_finalizations_no_update; UPDATE offline_finalizations SET body='{}'"));assert.throws(()=>f.store.reconcile(s),/FINALIZATION_INTEGRITY/);assert.throws(()=>f.store.adjudicateLateUsage(s,"late2"),/FINALIZATION_INTEGRITY/);
});
test("a computable digest without an already persisted evaluation receipt cannot finalize",t=>{
  const f=fixture(t),other=fixture(t),a=other.store.reconcile(s);assert.throws(()=>f.store.finalizePeriod(s,a.receiptDigest),/RECEIPT_NOT_FOUND/);
  assert.equal(f.sql(db=>db.prepare("SELECT count(*) n FROM offline_receipts").get().n),0);
});
test("two independent processes racing to adjudicate one event cannot post duplicate evidence",async t=>{
  const f=fixture(t),a=late(f),{spawn}=require("node:child_process"),modulePath=require.resolve("../src/brain/offlineSubscriptionPricingStore");
  const launch=(decisionId,delay)=>{
    const code=`const {openOfflineStore}=require(${JSON.stringify(modulePath)});const s=${JSON.stringify(s)};const store=openOfflineStore({filename:${JSON.stringify(f.filename)},fixtureOnly:true,readVerifiedSyntheticUsage:()=>{throw Error('unused')},readVerifiedSyntheticAdjudication:(q,eventId)=>{if(${delay}){process.stderr.write('locked\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,${delay})}return {...q,eventId,routeId:'STANDARD',seconds:60,occurredAt:${JSON.stringify(at)},decisionId:${JSON.stringify(decisionId)},disposition:'eligible_for_review',finalizationDigest:${JSON.stringify(a.finalizationDigest)}}}});try{console.log(JSON.stringify(store.adjudicateLateUsage(s,'late')))}catch(e){console.log(JSON.stringify({error:e.message}))}finally{store.close()}`;
    const p=spawn(process.execPath,["--no-warnings","-e",code]);let out="",err="",signal;const locked=new Promise(r=>signal=r);p.stdout.on("data",d=>out+=d);p.stderr.on("data",d=>{err+=d;if(err.includes("locked"))signal()});
    const result=new Promise((resolve,reject)=>{p.on("error",reject);p.on("close",n=>{signal();try{assert.equal(n,0,err);resolve(JSON.parse(out))}catch(e){reject(e)}})});return {locked,result};
  };
  const first=launch("D-1",300);await first.locked;const second=launch("D-2",0),[x,y]=await Promise.all([first.result,second.result]);assert.equal(x.inserted,true);assert.equal(y.error,"ADJUDICATION_CONFLICT_OR_INTEGRITY");assert.equal(f.sql(db=>db.prepare("SELECT count(*) n FROM offline_adjudications").get().n),1);
});
