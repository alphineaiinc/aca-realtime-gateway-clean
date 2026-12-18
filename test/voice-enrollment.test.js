'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createTenantResolver } = require('../src/voice/tenantResolver');
const sql = name => readFileSync(join(__dirname,'..','migrations',name+'.sql'),'utf8');

test('operator enrollment has no legacy login, public visibility or active route', async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE master_tenants (id serial PRIMARY KEY, email text NOT NULL, preferred_lang text, region text);
    CREATE TABLE businesses (id serial PRIMARY KEY, name text NOT NULL);
    INSERT INTO master_tenants(email) VALUES ('existing@example.test');
    INSERT INTO businesses(name) VALUES ('Existing');
    CREATE ROLE sample_reader;
  `);
  const before = await db.query('SELECT * FROM master_tenants CROSS JOIN businesses');
  for (const file of ['007_secure_voice_routing','008_voice_webhook_retries','019_pending_voice_enrollments']) {
    await db.exec(sql(file));
  }
  const insert = 'INSERT INTO aca_pending_voice_enrollments(business_name,owner_email,phone_number) VALUES ($1,$2,$3)';
  const args = ['Example','owner@example.test','+14165550112'];
  await db.query(insert,args);
  await assert.rejects(db.query(insert,['Different','other@example.test',args[2]]),{code:'23505'});
  await assert.rejects(db.query(insert,[args[0],args[1],'+14165550113']),{code:'23505'});
  await assert.rejects(db.query(insert,['Bad','bad@example.test','555']),{code:'23514'});
  const query = (s,p)=>db.query(s,p);
  const resolve = createTenantResolver({query});
  assert.equal((await resolve({calledNumber:args[2]})).reason,'UNKNOWN_NUMBER');
  assert.deepEqual((await db.query('SELECT * FROM master_tenants CROSS JOIN businesses')).rows,before.rows);
  const result = await db.query("SELECT has_table_privilege('sample_reader','aca_pending_voice_enrollments','SELECT') AS readable");
  assert.equal(result.rows[0].readable,false);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM aca_pending_voice_enrollments')).rows[0].n,1);
});
