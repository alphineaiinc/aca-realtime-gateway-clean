"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {mkdtempSync,rmSync}=require("node:fs"), {tmpdir}=require("node:os"), {join}=require("node:path");
const {DatabaseSync}=require("node:sqlite"), {spawn}=require("node:child_process");
const {openOfflineStore}=require("../src/brain/offlineSubscriptionPricingStore");
const s={tenantId:7,period:"2026-12",currency:"CAD"};
const terms=(scope=s)=>({...scope,baseMinor:19900,includedMinutes:400,overageMinorPerMinute:35,fixedCostMinor:1000,paymentBps:400,resellerBps:1000,targetMarginBps:4000,routes:[{routeId:"STANDARD",currency:scope.currency,allInCostMinorPerMinute:15}]});
const event=(eventId,seconds=60,scope=s)=>({...scope,eventId,kind:"voice_seconds",routeId:"STANDARD",seconds});
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"aca-close-")), filename=join(dir,"synthetic.sqlite");
  let events=[], store;
  const open=()=>openOfflineStore({filename,fixtureOnly:true,readVerifiedSyntheticUsage:scope=>({...scope,complete:true,events})});
  store=open();store.register(terms());t.after(()=>{try{store.close()}catch{}rmSync(dir,{recursive:true,force:true})});
  return {filename,get store(){return store},set:e=>events=e,restart:()=>{store.close();store=open()},sql:fn=>{const db=new DatabaseSync(filename);try{return fn(db)}finally{db.close()}}};
}
test("historical receipts are stable, canonical and bind event identity rather than totals",t=>{
  const f=fixture(t);f.set([event("b"),event("a")]);const a=f.store.reconcile(s);f.restart();f.set([event("a"),event("b")]);
  assert.equal(f.store.reconcile({currency:s.currency,period:s.period,tenantId:s.tenantId}).receiptDigest,a.receiptDigest);
  f.set([event("a"),event("b"),event("c")]);const b=f.store.reconcile(s);assert.notEqual(a.receiptDigest,b.receiptDigest);
  assert.equal(f.store.getReceipt(s,a.receiptDigest).quote.totalSeconds,120);assert.equal(f.store.getReceipt(s,b.receiptDigest).quote.totalSeconds,180);
  assert.equal(JSON.parse(f.store.getReceipt(s,a.receiptDigest).body).events[0].eventId,"a");
  const other={...s,tenantId:8};f.store.register(terms(other));f.set([event("a",60,other),event("z",60,other)]);assert.notEqual(f.store.reconcile(other).receiptDigest,a.receiptDigest);
  assert.throws(()=>f.store.getReceipt(other,a.receiptDigest),/RECEIPT_NOT_FOUND/);
});
test("close binds the exact prior receipt; stale close rolls back newly observed usage and receipt",t=>{
  const f=fixture(t);f.set([event("a")]);const a=f.store.reconcile(s);f.set([event("a"),event("b")]);
  assert.throws(()=>f.store.closePeriod(s,a.receiptDigest),/STALE_CLOSURE_RECEIPT/);
  assert.equal(f.sql(db=>db.prepare("SELECT count(*) n FROM offline_receipts").get().n),1);
  const b=f.store.reconcile(s);assert.equal(b.inserted,1);assert.equal(f.store.closePeriod(s,b.receiptDigest).inserted,true);
  f.restart();assert.equal(f.store.closePeriod(s,b.receiptDigest).inserted,false);assert.throws(()=>f.store.closePeriod(s,a.receiptDigest),/CLOSURE_RECEIPT_CONFLICT/);
});
test("late usage is persisted, excluded from frozen quote and idempotent across restart",t=>{
  const f=fixture(t);f.set([event("a",24000)]);const a=f.store.reconcile(s);f.store.closePeriod(s,a.receiptDigest);
  f.set([event("a",24000),event("late",600)]);const b=f.store.reconcile(s);assert.equal(b.closed,true);assert.equal(b.inserted,0);assert.equal(b.quarantined,1);assert.equal(b.quarantineCount,1);assert.equal(b.eventCount,1);assert.deepEqual(b.quote,a.quote);assert.equal(b.receiptDigest,a.receiptDigest);
  f.restart();const c=f.store.reconcile(s);assert.equal(c.quarantined,0);assert.equal(c.quarantineCount,1);assert.equal(c.quote.paymentAuthorized,false);
});
test("late identity conflicts and incomplete snapshots roll back all pending quarantine inserts",t=>{
  const f=fixture(t);f.set([event("a")]);const a=f.store.reconcile(s);f.store.closePeriod(s,a.receiptDigest);f.set([event("a"),event("late")]);f.store.reconcile(s);
  f.set([event("new"),event("a"),event("late",61)]);assert.throws(()=>f.store.reconcile(s),/USAGE_IDENTITY_CONFLICT/);
  f.set([event("new"),event("a")]);assert.throws(()=>f.store.reconcile(s),/INCOMPLETE_OR_STALE_SNAPSHOT/);
  f.set([event("a"),event("late"),event("new")]);assert.equal(f.store.reconcile(s).quarantined,1);
});
test("quarantined identities cannot be replayed in another period, but tenants are independent",t=>{
  const f=fixture(t);const a=f.store.reconcile(s);f.store.closePeriod(s,a.receiptDigest);f.set([event("late")]);f.store.reconcile(s);
  const next={...s,period:"2027-01"};f.store.register(terms(next));f.set([event("late",60,next)]);assert.throws(()=>f.store.reconcile(next),/USAGE_IDENTITY_CONFLICT/);
  const other={...s,tenantId:8};f.store.register(terms(other));f.set([event("late",60,other)]);assert.equal(f.store.reconcile(other).inserted,1);
});
test("database denies evidence update/delete/replace even with recursive triggers disabled",t=>{
  const f=fixture(t);const a=f.store.reconcile(s);f.store.closePeriod(s,a.receiptDigest);f.set([event("late")]);f.store.reconcile(s);
  f.sql(db=>{db.exec("PRAGMA recursive_triggers=OFF; PRAGMA foreign_keys=ON");for(const table of ["offline_receipts","offline_closures","offline_late_usage"])for(const sql of [`UPDATE ${table} SET currency=currency`,`DELETE FROM ${table}`,`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`])assert.throws(()=>db.exec(sql),/IMMUTABLE_PERIOD_EVIDENCE|PERIOD_CLOSED/);
    assert.throws(()=>db.exec("INSERT INTO offline_usage VALUES(7,'direct','2026-12','CAD','STANDARD',60)"),/PERIOD_CLOSED_OR_LATE/);
  });
});
test("receipt corruption fails closed before new quarantine is admitted",t=>{
  const f=fixture(t);const a=f.store.reconcile(s);f.store.closePeriod(s,a.receiptDigest);
  f.sql(db=>db.exec("DROP TRIGGER offline_receipts_no_update; UPDATE offline_receipts SET body='{}'"));
  f.set([event("late")]);assert.throws(()=>f.store.reconcile(s),/RECEIPT_INTEGRITY/);assert.throws(()=>f.store.getReceipt(s,a.receiptDigest),/RECEIPT_INTEGRITY/);
  assert.equal(f.sql(db=>db.prepare("SELECT count(*) n FROM offline_late_usage").get().n),0);
});
function child(filename,events,operation,digest,delay=0) {
  const modulePath=require.resolve("../src/brain/offlineSubscriptionPricingStore");
  const code=`const {openOfflineStore}=require(${JSON.stringify(modulePath)});const s=${JSON.stringify(s)};const store=openOfflineStore({filename:${JSON.stringify(filename)},fixtureOnly:true,readVerifiedSyntheticUsage:scope=>{if(${delay}){process.stderr.write('locked\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,${delay})}return {...scope,complete:true,events:${JSON.stringify(events)}}}});try{const r=store[${JSON.stringify(operation)}](s,${JSON.stringify(digest)});console.log(JSON.stringify(r))}catch(e){console.log(JSON.stringify({error:e.message}))}finally{store.close()}`;
  const p=spawn(process.execPath,["--no-warnings","-e",code]);let out="",err="",notify;const locked=new Promise(r=>notify=r);
  p.stdout.on("data",d=>out+=d);p.stderr.on("data",d=>{err+=d;if(err.includes("locked"))notify()});
  const result=new Promise((resolve,reject)=>{p.on("error",reject);p.on("close",n=>{notify();try{assert.equal(n,0,err);resolve(JSON.parse(out))}catch(e){reject(e)}})});
  return {locked,result};
}
test("separate processes serialize close before competing reconciliation",async t=>{
  const f=fixture(t);f.set([event("a")]);const a=f.store.reconcile(s);
  const first=child(f.filename,[event("a")],"closePeriod",a.receiptDigest,350);await first.locked;
  const second=child(f.filename,[event("a"),event("late")],"reconcile");const [x,y]=await Promise.all([first.result,second.result]);
  assert.equal(x.inserted,true);assert.equal(y.closed,true);assert.equal(y.quarantined,1);assert.equal(y.receiptDigest,a.receiptDigest);
});
test("separate processes serialize competing reconciliation before stale close",async t=>{
  const f=fixture(t);f.set([event("a")]);const a=f.store.reconcile(s);
  const first=child(f.filename,[event("a"),event("b")],"reconcile",undefined,350);await first.locked;
  const second=child(f.filename,[event("a"),event("b")],"closePeriod",a.receiptDigest);const [x,y]=await Promise.all([first.result,second.result]);
  assert.equal(x.inserted,1);assert.equal(y.error,"STALE_CLOSURE_RECEIPT");
  f.set([event("a"),event("b")]);assert.equal(f.store.closePeriod(s,x.receiptDigest).inserted,true);
});
