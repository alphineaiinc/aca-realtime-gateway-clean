'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const {isolated}=require('./helpers/isolated.cjs');
const {prepareSupervisedPilot}=require('../scripts/prepare-request-pilot.cjs');
const {createTenantResolver}=require('../src/voice/tenantResolver');

test('legacy identity paths cannot read accounts, provision, or mint credentials',async t=>{
  let touches=0;
  const db={query:async()=>{touches++;return {rows:[{id:5}]};},connect:async()=>{touches++;throw Error('unexpected connection');}};
  const mocks={'../db/pool':db,pg:{Pool:class{constructor(){return db;}}},
    dotenv:{config(){}},jsonwebtoken:{sign(){touches++;return 'fixture';}}};
  const env={PROVISION_API_KEY:'operator-fixture',JWT_SECRET:'simulated'};
  const app=express();
  app.use(express.json());
  app.use('/tenant',isolated('src/routes/tenant.js',mocks,env));
  app.use(isolated('src/routes/public.js',mocks,env));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  for(const path of ['/tenant/login','/tenant/provision','/public/login','/public/signup']){
    const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','x-api-key':env.PROVISION_API_KEY},
      body:JSON.stringify({tenant_id:5,email:'owner@example.test',business_name:'Example'})});
    assert.equal(r.status,403,path);
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.deepEqual(await r.json(),{ok:false,error:'verified_onboarding_required'});
  }
  assert.equal(touches,0);
  assert.equal((await fetch(base+'/public/test')).status,200);
});

test('operator preparation preserves the original tenant, issues no login and starts inactive',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE master_tenants(id serial PRIMARY KEY,email text NOT NULL,preferred_lang text,region text,api_key text,jwt_secret text);
    CREATE TABLE businesses(id serial PRIMARY KEY,name text NOT NULL,email text);
    INSERT INTO master_tenants(email) VALUES ('existing@example.test');
    INSERT INTO businesses(name) VALUES ('Existing');
  `);
  for(const file of ['007_secure_voice_routing','008_voice_webhook_retries','019_pending_voice_enrollments','021_voice_owner_confirmation']){
    await db.exec(readFileSync(join(__dirname,'../migrations',file+'.sql'),'utf8'));
  }
  const args={phone:'+14165550121',receipt:'a'.repeat(64),locale:'en-CA',region:'CA'};
  const query=(sql,args)=>db.query(sql,args);
  const resolve=createTenantResolver({query});
  const status=()=>resolve({calledNumber:args.phone});
  await query("INSERT INTO aca_pending_voice_enrollments VALUES('Example','owner@example.test',$1,now())",[args.phone]);
  await assert.rejects(prepareSupervisedPilot(db,args));
  await query('INSERT INTO aca_voice_owner_confirmations SELECT phone_number,business_name,owner_email,now(),$1,NULL FROM aca_pending_voice_enrollments',[args.receipt]);
  await assert.rejects(prepareSupervisedPilot(db,{...args,receipt:'b'.repeat(64)}));
  await db.exec("INSERT INTO businesses(id,name) VALUES(2,'Do not change')");
  await assert.rejects(prepareSupervisedPilot(db,args));
  assert.equal((await query('SELECT count(*)::int n FROM master_tenants')).rows[0].n,1);
  assert.equal((await query('SELECT name FROM businesses WHERE id=2')).rows[0].name,'Do not change');
  assert.equal((await status()).reason,'UNKNOWN_NUMBER');
  const prepared=await prepareSupervisedPilot(db,args);
  assert.equal(prepared.active,false);
  assert.equal((await status()).reason,'INACTIVE_NUMBER');
  const row=(await query('SELECT t.api_key,t.jwt_secret,b.name FROM master_tenants t JOIN businesses b USING(id) WHERE t.id=$1',[prepared.tenantId])).rows[0];
  assert.deepEqual(row,{api_key:null,jwt_secret:null,name:'Example'});
  await assert.rejects(prepareSupervisedPilot(db,args));
  // Test data only. No activation path is exported by the operator library.
  await db.exec("UPDATE tenant_phone_numbers SET is_active=true");
  assert.equal((await status()).reason,'INACTIVE_WORKFLOW');
  await db.exec("UPDATE tenant_workflow_configs SET is_active=true;UPDATE voice_workflow_definitions SET is_active=true");
  assert.equal((await status()).requestBusiness,'Example');
  await db.exec('UPDATE tenant_phone_numbers SET is_active=false');
  assert.equal((await status()).reason,'INACTIVE_NUMBER');
  assert.equal((await query('SELECT name FROM businesses WHERE id=1')).rows[0].name,'Existing');
});
