"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {randomBytes}=require("node:crypto");
const {openPostgresStore,fixtureSchema}=require("../src/brain/postgresSubscriptionPricingStore");
const s={tenantId:7,period:"2026-12",currency:"CAD"};
const terms=(scope=s)=>({...scope,baseMinor:19900,includedMinutes:400,overageMinorPerMinute:35,fixedCostMinor:1000,paymentBps:400,resellerBps:1000,targetMarginBps:4000,routes:[{routeId:"STANDARD",currency:scope.currency,allInCostMinorPerMinute:15}]});
const event=(eventId,seconds=60,scope=s)=>({...scope,eventId,kind:"voice_seconds",routeId:"STANDARD",seconds});
const closedAt="2027-01-01T00:00:00.000Z";
async function fixture(t){
 const {Pool}=require("pg");
 // Explicit local disposable server only; never use DATABASE_URL or ambient PG settings.
 const config={host:"127.0.0.1",port:55439,user:"aca_fixture",database:"aca_fixture",password:"aca_fixture_local_only",ssl:false,max:4,connectionTimeoutMillis:3000};
 const pool=new Pool(config), schema="aca_fixture_"+randomBytes(12).toString("hex");
 let events=[];
 const open=(p=pool)=>openPostgresStore({pool:p,schema,fixtureOnly:true,readVerifiedSyntheticUsage:scope=>({...scope,complete:true,events,observedAt:closedAt})});
 t.after(async()=>{try{await pool.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE')}finally{await pool.end()}});
 const c=await pool.connect();try{await c.query("BEGIN");await c.query('CREATE SCHEMA "'+schema+'"');await c.query('SET LOCAL search_path TO "'+schema+'", pg_catalog');await c.query(fixtureSchema);await c.query("COMMIT")}catch(e){await c.query("ROLLBACK");throw e}finally{c.release()}
 const store=open();await store.register(terms());
 return {store,pool,schema,open,config,set:e=>{events=e}};
}
const enabled=process.env.ACA_LOCAL_POSTGRES_FIXTURE==="1";
const check=(name,fn)=>test(name,{skip:!enabled},fn);
check("closure and receipt survive independent pool reconnect; late usage never reprices",async t=>{
 const f=await fixture(t);f.set([event("a")]);const first=await f.store.closePeriod({...s,closedAt});
 const {Pool}=require("pg"), second=new Pool(f.config);t.after(()=>second.end());const reopened=f.open(second);
 assert.deepEqual((await reopened.closePeriod({...s,closedAt})).receipt,first.receipt);
 f.set([event("a"),event("late")]);const late=await reopened.reconcile(s);assert.equal(late.quote,null);assert.equal(late.quarantined,1);assert.equal((await reopened.reconcile(s)).quarantined,0);assert.equal((await reopened.status(s)).receiptCount,1);
});
check("immutable receipt closure and quarantine reject update delete truncate",async t=>{
 const f=await fixture(t);f.set([event("a")]);await f.store.closePeriod({...s,closedAt});f.set([event("late")]);await f.store.reconcile(s);
 for(const table of ["offline_evaluation_receipts","offline_period_closures","offline_late_usage_quarantine"]){const q='"'+f.schema+'".'+table;for(const sql of ["UPDATE "+q+" SET period=period","DELETE FROM "+q,"TRUNCATE "+q])await assert.rejects(f.pool.query(sql),/IMMUTABLE_ROW/)}
});
check("concurrent independent transactions produce one insert and receipt",async t=>{
 const f=await fixture(t);f.set([event("race")]);const results=await Promise.all([f.store.reconcile(s),f.open().reconcile(s)]);assert.deepEqual(results.map(r=>r.inserted).sort(),[0,1]);assert.equal((await f.store.status(s)).receiptCount,1);
});
check("identity conflict rolls back earlier sorted insertion",async t=>{
 const f=await fixture(t);f.set([event("z")]);await f.store.reconcile(s);f.set([event("a"),event("z",61)]);await assert.rejects(f.store.reconcile(s),/USAGE_IDENTITY_CONFLICT/);f.set([event("a"),event("z")]);assert.equal((await f.store.reconcile(s)).inserted,1);
});
check("quarantined identity cannot be priced in another period",async t=>{
 const f=await fixture(t);await f.store.closePeriod({...s,closedAt});f.set([event("late")]);await f.store.reconcile(s);const next={...s,period:"2027-01"};await f.store.register(terms(next));f.set([event("late",60,next)]);await assert.rejects(f.store.reconcile(next),/QUARANTINE_IDENTITY_CONFLICT/);assert.equal((await f.store.status(next)).receiptCount,0);
});

check("corrupt closure binding denies status and late quarantine",async t=>{
 const f=await fixture(t);f.set([event("a")]);await f.store.closePeriod({...s,closedAt});
 const q='"'+f.schema+'".offline_period_closures';
 await f.pool.query("ALTER TABLE "+q+" DISABLE TRIGGER immutable_row");
 await f.pool.query("UPDATE "+q+" SET event_count=2");
 await f.pool.query("ALTER TABLE "+q+" ENABLE TRIGGER immutable_row");
 await assert.rejects(f.store.status(s),/CLOSURE_INTEGRITY/);
 f.set([event("late")]);await assert.rejects(f.store.reconcile(s),/CLOSURE_INTEGRITY/);
 const rows=await f.pool.query('SELECT count(*) AS n FROM "'+f.schema+'".offline_late_usage_quarantine');
 assert.equal(rows.rows[0].n,"0");
});

check("status returns validated closure digest rather than usage snapshot digest",async t=>{
 const f=await fixture(t);assert.equal((await f.store.status(s)).closureDigest,null);
 f.set([event("digest")]);const closed=await f.store.closePeriod({...s,closedAt});
 assert.notEqual(closed.closure.closureDigest,closed.closure.payload.snapshotDigest);
 assert.equal((await f.store.status(s)).closureDigest,closed.closure.closureDigest);
 const {Pool}=require("pg"),second=new Pool(f.config);t.after(()=>second.end());
 assert.equal((await f.open(second).status(s)).closureDigest,closed.closure.closureDigest);
 f.set([event("digest"),event("late")]);await f.store.reconcile(s);
 assert.equal((await f.store.status(s)).closureDigest,closed.closure.closureDigest);
});

check("persisted evidence binds terms closure and receipt without usage callback",async t=>{
 const f=await fixture(t);
 const {validateEvidence}=require("../src/brain/commercialEvidence");
 assert.equal(validateEvidence(s,await f.store.readEvidence(s)).closed,false);
 f.set([event("evidence")]);const closed=await f.store.closePeriod({...s,closedAt});
 f.set(null);
 const evidence=await f.store.readEvidence(s);
 assert.deepEqual(evidence.closure,closed.closure);
 assert.deepEqual(evidence.receipt,closed.receipt);
 assert.equal(validateEvidence(s,evidence).closureDigest,closed.closure.closureDigest);
 await assert.rejects(f.store.readEvidence({...s,currency:"USD"}),/TERMS_NOT_FOUND/);
});
