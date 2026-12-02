"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {mkdtempSync,rmSync}=require("node:fs"), {tmpdir}=require("node:os"), {join}=require("node:path");
const {DatabaseSync}=require("node:sqlite");
const {openOfflineStore}=require("../src/brain/offlineSubscriptionPricingStore");
const s={tenantId:7,period:"2026-12",currency:"CAD"};
const terms=(scope=s,changes={})=>({...scope,baseMinor:19900,includedMinutes:400,overageMinorPerMinute:35,fixedCostMinor:1000,paymentBps:400,resellerBps:1000,targetMarginBps:4000,routes:[{routeId:"STANDARD",currency:scope.currency,allInCostMinorPerMinute:15}],...changes});
const event=(eventId,seconds,scope=s,changes={})=>({...scope,eventId,kind:"voice_seconds",routeId:"STANDARD",seconds,...changes});
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"aca-price-")), filename=join(dir,"synthetic.sqlite");
  let events=[], override={}, store;
  const open=()=>openOfflineStore({filename,fixtureOnly:true,readVerifiedSyntheticUsage:scope=>({...scope,complete:true,events,...override})});
  store=open();t.after(()=>{try{store.close()}catch{}rmSync(dir,{recursive:true,force:true})});
  return {filename,get store(){return store},set:(e,o={})=>{events=e;override=o},restart:()=>{store.close();store=open()}};
}
test("durable immutable period terms and idempotent registration survive reopen",t=>{
  const f=fixture(t), a=f.store.register(terms());assert.equal(a.inserted,true);
  f.restart();assert.deepEqual(f.store.register(terms()),{inserted:false,digest:a.digest});
  assert.equal(f.store.reconcile(s).quote.termsDigest,a.digest);
  assert.throws(()=>f.store.register(terms(s,{baseMinor:20000})),/PERIOD_TERMS_CONFLICT/);
  assert.throws(()=>f.store.register(terms({...s,currency:"USD"})),/PERIOD_TERMS_CONFLICT/);
});
test("tenant and period scope separate, missing or wrong currency denied",t=>{
  const f=fixture(t);f.store.register(terms());
  for(const other of [{...s,tenantId:8},{...s,period:"2027-01"}]){assert.throws(()=>f.store.reconcile(other),/TERMS_NOT_FOUND/);f.store.register(terms(other));assert.equal(f.store.reconcile(other).quote.tenantId,other.tenantId)}
  assert.throws(()=>f.store.reconcile({...s,currency:"USD"}),/TERMS_NOT_FOUND/);
});
test("trusted snapshot exact-second reconciliation and duplicate retry across restart",t=>{
  const f=fixture(t);f.store.register(terms());f.set([event("a",24000),event("b",61)]);
  const first=f.store.reconcile(s);assert.equal(first.inserted,2);assert.equal(first.quote.overageMinor,36);assert.equal(first.quote.paymentAuthorized,false);
  f.restart();f.set([event("b",61),event("a",24000)]);const again=f.store.reconcile(s);assert.equal(again.inserted,0);assert.deepEqual(again.quote,first.quote);
});
test("append-only growth and stale snapshot denial",t=>{
  const f=fixture(t);f.store.register(terms());f.set([event("a",60)]);f.store.reconcile(s);
  f.set([event("a",60),event("b",60)]);assert.equal(f.store.reconcile(s).inserted,1);
  f.set([event("a",60)]);assert.throws(()=>f.store.reconcile(s),/INCOMPLETE_OR_STALE_SNAPSHOT/);
  f.set([event("a",60),event("b",60)]);assert.equal(f.store.reconcile(s).eventCount,2);
});
test("conflicting event identity rolls back preceding insert",t=>{
  const f=fixture(t);f.store.register(terms());f.set([event("a",60)]);f.store.reconcile(s);
  f.set([event("b",30),event("a",61)]);assert.throws(()=>f.store.reconcile(s),/USAGE_IDENTITY_CONFLICT/);
  f.set([event("a",60),event("b",30)]);assert.equal(f.store.reconcile(s).inserted,1);
});
test("event replay across periods denied, same identifier separate tenant permitted",t=>{
  const f=fixture(t);f.store.register(terms());f.set([event("a",60)]);f.store.reconcile(s);
  const next={...s,period:"2027-01"};f.store.register(terms(next));f.set([event("a",60,next)]);assert.throws(()=>f.store.reconcile(next),/USAGE_IDENTITY_CONFLICT/);
  const other={...s,tenantId:8};f.store.register(terms(other));f.set([event("a",60,other)]);assert.equal(f.store.reconcile(other).inserted,1);
});
test("invalid snapshot scope, completeness, duplicate events, unknown route and wrong kind denied",t=>{
  const f=fixture(t);f.store.register(terms());
  for(const [events,override] of [[[],{complete:false}],[[],{currency:"USD"}],[[event("a",60),event("a",60)],{}],[[event("a",60,s,{routeId:"UNKNOWN"})],{}],[[event("a",60,s,{kind:"ai_tokens"})],{}],[[event("a",0)],{}],[[event("a",60,{...s,tenantId:8})],{}]]){f.set(events,override);assert.throws(()=>f.store.reconcile(s))}
  f.set([event("a",60)]);assert.equal(f.store.reconcile(s).inserted,1);
});
test("database blocks terms and usage updates, deletes and replace with recursive triggers enabled",t=>{
  const f=fixture(t);f.store.register(terms());f.set([event("a",60)]);f.store.reconcile(s);
  const db=new DatabaseSync(f.filename);try{db.exec("PRAGMA recursive_triggers=ON");for(const sql of ["UPDATE offline_terms SET body='{}'","DELETE FROM offline_terms","INSERT OR REPLACE INTO offline_terms SELECT * FROM offline_terms","UPDATE offline_usage SET seconds=1","DELETE FROM offline_usage","INSERT OR REPLACE INTO offline_usage SELECT * FROM offline_usage"])assert.throws(()=>db.exec(sql),/IMMUTABLE_/)}finally{db.close()}
});
test("canonical digest validation rejects privileged file tampering",t=>{
  const f=fixture(t);f.store.register(terms());const db=new DatabaseSync(f.filename);try{db.exec("DROP TRIGGER offline_terms_no_update; UPDATE offline_terms SET digest='0000000000000000000000000000000000000000000000000000000000000000'")}finally{db.close()}
  assert.throws(()=>f.store.reconcile(s),/TERMS_INTEGRITY/);
});
test("quote failure rolls back all newly inserted synthetic events",t=>{
  const f=fixture(t);f.store.register(terms(s,{baseMinor:100,includedMinutes:1,fixedCostMinor:45,paymentBps:0,resellerBps:0,overageMinorPerMinute:25}));
  f.set([event("a",61)]);assert.throws(()=>f.store.reconcile(s),/QUOTE_MARGIN_BOUNDARY/);
  f.set([event("a",60)]);assert.equal(f.store.reconcile(s).inserted,1);
});
test("explicit fixture-only admission required and no raw usage input accepted",t=>{
  assert.throws(()=>openOfflineStore({filename:":memory:",fixtureOnly:false,readVerifiedSyntheticUsage:()=>{}}),/FIXTURE_ONLY/);
  const f=fixture(t);f.store.register(terms());assert.throws(()=>f.store.reconcile({...s,events:[event("a",60)]}),/INVALID_SHAPE/);
});
