"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {REQUIRED,evaluatePilotReadiness}=require("../src/monitor/pilotReadiness");
const full=()=>Object.fromEntries(REQUIRED.map(k=>[k,true]));
test("computed terminal acceptance cannot substitute for a data assertion",()=>{
 const e=full();let reads=0;Object.defineProperty(e,"stagingAcceptance",{get(){reads++;return true}});
 const r=evaluatePilotReadiness(e);assert.equal(r.ready,false);assert.deepEqual(r.missing,["stagingAcceptance"]);assert.equal(reads,0);assert.equal(r.activationAuthorized,false);
});
test("throwing evidence accessor fails closed without invocation",()=>{
 const e=full();Object.defineProperty(e,"deliveryReconciliation",{get(){throw Error("unavailable")}});
 const r=evaluatePilotReadiness(e);assert.equal(r.ready,false);assert.deepEqual(r.missing,["deliveryReconciliation"]);
});
test("revoked proxy evidence fails closed without throwing",()=>{
 const {proxy,revoke}=Proxy.revocable(full(),{});revoke();const r=evaluatePilotReadiness(proxy);assert.equal(r.ready,false);assert.deepEqual(r.missing,[...REQUIRED]);assert.equal(r.activationAuthorized,false);
});
test("accessor cannot manufacture another gate during evaluation",()=>{
 const e=full();delete e.stagingAcceptance;Object.defineProperty(e,"verifiedRouting",{get(){e.stagingAcceptance=true;return true}});
 const r=evaluatePilotReadiness(e);assert.equal(r.ready,false);assert.deepEqual(r.missing,["verifiedRouting","stagingAcceptance"]);assert.equal(Object.hasOwn(e,"stagingAcceptance"),false);
});
test("plain data gate assertions still express checklist completeness only",()=>{
 const e=Object.freeze(full());assert.deepEqual(evaluatePilotReadiness(e),{ready:true,missing:[],activationAuthorized:false});
});
