"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {createTerms,quote}=require("../src/brain/subscriptionPricingEvaluation");
const route=(routeId="STANDARD",cost=15,currency="CAD")=>({routeId,currency,allInCostMinorPerMinute:cost});
const input=(changes={})=>({tenantId:7,period:"2026-12",currency:"CAD",baseMinor:19900,includedMinutes:400,overageMinorPerMinute:35,fixedCostMinor:1000,paymentBps:400,resellerBps:1000,targetMarginBps:4000,routes:[route()],...changes});
const usage=(seconds=24000,changes={})=>({tenantId:7,period:"2026-12",currency:"CAD",routes:[{routeId:"STANDARD",seconds}],...changes});
test("four approved-for-evaluation scenario calculations",()=>{
  for(const [base,minutes,fixed,expected] of [[9900,200,1000,4514],[19900,400,1000,10114],[39900,900,2000,18814],[99900,2000,5000,50914]]){
    const q=quote(createTerms(input({baseMinor:base,includedMinutes:minutes,fixedCostMinor:fixed})),usage(minutes*60));
    assert.equal(q.contributionMinor,expected);assert.equal(q.overageMinor,0);assert.equal(q.totalMinor,base);
  }
});
test("direct contribution and unused allowance",()=>{
  const t=createTerms(input({resellerBps:0}));assert.equal(quote(t,usage()).contributionMinor,12104);
  const q=quote(t,usage(0));assert.equal(q.totalMinor,19900);assert.equal(q.includedSeconds,0);assert.equal(q.overageSeconds,0);
});
test("exact seconds and single aggregate upward rounding",()=>{
  const t=createTerms(input());const q=quote(t,usage(24061));
  assert.equal(q.includedSeconds,24000);assert.equal(q.overageSeconds,61);assert.equal(q.overageMinor,36);assert.equal(q.totalMinor,19936);
  assert.equal(quote(t,usage(24001)).overageMinor,1);assert.equal(quote(t,usage(24000)).overageMinor,0);
});
test("canonical immutable snapshot independent of source mutation",()=>{
  const i=input({routes:[route("B",14),route("A",15)]}),t=createTerms(i);
  assert.equal(t.digest,createTerms(input({routes:[route("A",15),route("B",14)]})).digest);
  i.routes[0].allInCostMinorPerMinute=999;i.baseMinor=1;
  assert.equal(t.baseMinor,19900);assert.equal(t.routes[1].allInCostMinorPerMinute,14);
  assert.throws(()=>{t.routes[0].allInCostMinorPerMinute=1},TypeError);assert.throws(()=>{t.baseMinor=1},TypeError);
  assert.notEqual(t.digest,createTerms(input({routes:[route("A",15),route("B",13)]})).digest);
});
test("unissued, deserialized and altered terms rejected",()=>{
  const t=createTerms(input());for(const x of [{...t},JSON.parse(JSON.stringify(t)),null])assert.throws(()=>quote(x,usage()),/UNISSUED_TERMS/);
});
test("scope and currency isolation",()=>{
  const t=createTerms(input());for(const changes of [{tenantId:8},{period:"2027-01"},{currency:"USD"}])assert.throws(()=>quote(t,usage(0,changes)),/USAGE_SCOPE_MISMATCH/);
  const usd=createTerms(input({currency:"USD",routes:[route("STANDARD",15,"USD")]}));assert.equal(quote(usd,usage(0,{currency:"USD"})).currency,"USD");
  assert.throws(()=>createTerms(input({currency:"EUR"})),/INVALID_SCOPE/);assert.throws(()=>createTerms(input({routes:[route("STANDARD",15,"USD")]})),/INVALID_ROUTE_SCOPE/);
});
test("reject malformed periods and non-integer or unsafe inputs",()=>{
  for(const changes of [{period:"2026-13"},{period:"2026-1"},{tenantId:0},{baseMinor:1.2},{includedMinutes:-1},{overageMinorPerMinute:0},{fixedCostMinor:NaN},{paymentBps:Infinity},{includedMinutes:Number.MAX_SAFE_INTEGER}])assert.throws(()=>createTerms(input(changes)));
  for(const seconds of [-1,1.1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,"60"])assert.throws(()=>quote(createTerms(input()),usage(seconds)));
});
test("deny infeasible fees and insufficient base or overage margin",()=>{
  assert.throws(()=>createTerms(input({paymentBps:5000,resellerBps:1000})),/INFEASIBLE_MARGIN/);
  assert.throws(()=>createTerms(input({routes:[route("STANDARD",33)]})),/BASE_MARGIN_BOUNDARY/);
  assert.throws(()=>createTerms(input({overageMinorPerMinute:32})),/OVERAGE_MARGIN_BOUNDARY/);
  assert.doesNotThrow(()=>createTerms(input({overageMinorPerMinute:33})));
});
test("unknown, duplicate, empty and zero-cost routes rejected",()=>{
  for(const routes of [[],[route("STANDARD",0)],[route(),route()],[route("bad route")]])assert.throws(()=>createTerms(input({routes})));
  const t=createTerms(input({routes:[route(),route("SECOND",12)]}));
  assert.throws(()=>quote(t,usage(0,{routes:[{routeId:"UNKNOWN",seconds:1}]})),/UNAPPROVED_OR_DUPLICATE_ROUTE/);
  assert.throws(()=>quote(t,usage(0,{routes:[{routeId:"STANDARD",seconds:1},{routeId:"STANDARD",seconds:1}]})),/UNAPPROVED_OR_DUPLICATE_ROUTE/);
});
test("mixed route usage shares allowance without per-call rounding",()=>{
  const t=createTerms(input({routes:[route(),route("SECOND",12)]}));
  const a=[{routeId:"STANDARD",seconds:12001},{routeId:"SECOND",seconds:12000}];
  const q=quote(t,usage(0,{routes:a}));assert.equal(q.overageMinor,1);assert.equal(q.totalSeconds,24001);assert.equal(q.modeledCostMinor,6401);
  assert.deepEqual(q,quote(t,usage(0,{routes:[...a].reverse()})));
});
test("rounding can fail closed at exact margin boundary",()=>{
  const t=createTerms(input({baseMinor:100,includedMinutes:1,fixedCostMinor:0,paymentBps:0,resellerBps:0,targetMarginBps:4000,overageMinorPerMinute:100,routes:[route("STANDARD",60)]}));
  // 2 seconds additional: charge 4 cents, cost 2 cents, margin stays >=40%.
  assert.equal(quote(t,usage(62)).overageMinor,4);
  const tight=createTerms(input({baseMinor:100,includedMinutes:1,fixedCostMinor:0,paymentBps:0,resellerBps:0,targetMarginBps:4000,overageMinorPerMinute:100,routes:[route("STANDARD",60)]}));
  assert.equal(quote(tight,usage(61)).contributionMinor,41);
  const fractional=createTerms(input({baseMinor:100,includedMinutes:1,fixedCostMinor:45,paymentBps:0,resellerBps:0,targetMarginBps:4000,overageMinorPerMinute:25}));
  assert.throws(()=>quote(fractional,usage(61)),/QUOTE_MARGIN_BOUNDARY/);
});
test("safe output bound and no financial authority",()=>{
  const t=createTerms(input({overageMinorPerMinute:Number.MAX_SAFE_INTEGER}));assert.throws(()=>quote(t,usage(24120)),/UNSAFE_RESULT/);
  const q=quote(createTerms(input()),usage());assert.equal(q.evaluationOnly,true);assert.equal(q.paymentAuthorized,false);assert.equal(q.entitlementsGranted,false);assert.ok(Object.isFrozen(q));
});
test("reject extra fields and accessor input",()=>{
  assert.throws(()=>createTerms(input({active:true})),/INVALID_SHAPE/);
  const i=input();Object.defineProperty(i,"baseMinor",{get(){throw Error("unexpected accessor")}});assert.throws(()=>createTerms(i),/INVALID_SHAPE/);
  assert.throws(()=>quote(createTerms(input()),usage(0,{providerEventId:"fake"})),/INVALID_SHAPE/);
});
