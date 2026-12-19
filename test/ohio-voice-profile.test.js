'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {PGlite} = require('@electric-sql/pglite');
const {isolated} = require('./helpers/isolated.cjs');
const express = require('express');
const jwt = require('jsonwebtoken');

test('profile editor and call loader agree across two tenants and two languages', async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE master_tenants (id integer PRIMARY KEY, preferred_lang text);
    INSERT INTO master_tenants VALUES (71, 'en-CA'), (72, 'fr-CA');
    CREATE TABLE voice_profiles (tenant_id integer, language_code text, voice_id text);
    INSERT INTO voice_profiles VALUES (72,'fr-CA','legacy');
  `);
  await db.exec(readFileSync(join(__dirname,'../migrations/020_voice_profile_compatibility.sql'),'utf8'));
  const pool = {async query(sql,params) {
    const {rows} = await db.query(sql,Array.from(params));
    return {rows,rowCount:rows.length};
  }};
  const secret = 'synthetic-test-only';
  const router = isolated('src/routes/voice.js',{'../db/pool':pool,'../../tts':{}},{JWT_SECRET:secret});
  const loader = isolated('src/brain/utils/voiceProfileLoader.js',{'../../db/pool':pool});
  const app = express();
  app.use('/voice',router);
  const server = app.listen(0,'127.0.0.1');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await new Promise(resolve=>server.once('listening',resolve));
  const url = 'http://127.0.0.1:'+server.address().port+'/voice/profile';
  const request = async (id,data,query='')=>{
    const response = await fetch(url+query,{
      method:data?'POST':'GET',
      headers:{authorization:'Bearer '+jwt.sign({tenant_id:id},secret),'content-type':'application/json'},
      body:data?JSON.stringify(data):undefined
    });
    assert.equal(response.status,200);
    return (await response.json()).profile;
  };
  for (const [id,language_code,voice_id] of [[71,'en-CA','first'],[71,'fr-CA','second'],[72,'fr-CA','third'],[71,'fr-CA','corrected']]) {
    await request(id,{language_code,voice_id});
  }
  assert.equal((await request(71)).voice_id,'first');
  assert.equal((await request(71,null,'?language_code=fr-CA')).voice_id,'corrected');
  assert.equal((await loader.getTenantVoiceProfile(71,'en-CA')).voice_id,'first');
  assert.equal((await loader.getTenantVoiceProfile(71,'fr-CA')).voice_id,'corrected');
  assert.equal((await loader.getTenantVoiceProfile(72,'fr-CA')).voice_id,'third');
  assert.equal((await loader.getTenantVoiceProfile(72,'en-CA')).voice_id,null);
  assert.equal((await db.query('select voice_id from voice_profiles')).rows[0].voice_id,'legacy');
});
