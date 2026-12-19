"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {once} = require("node:events");
const express = require("express");
const jwt = require("jsonwebtoken");
const {PGlite} = require("@electric-sql/pglite");
const {isolated} = require("./helpers/isolated.cjs");
const {voiceDefaults, defaultSpeechVoice, speechProvider} = require("../src/voice/voiceDefaults");

test("default voice and server configuration are independent of the tenant locale",()=>{
  assert.equal(voiceDefaults.provider,"openai");
  assert.equal(voiceDefaults.voice,"marin");
  assert.equal(voiceDefaults.realtimeModel,"gpt-realtime-mini");
  assert.equal(speechProvider({}),"openai");
  assert.equal(speechProvider({TTS_PROVIDER:" ElevenLabs "}),"elevenlabs");
  const env={OPENAI_TTS_VOICE:"nova", OPENAI_TTS_VOICE_EN_CA:"cedar"};
  assert.equal(defaultSpeechVoice(env,"en-CA"),"cedar");
  assert.equal(defaultSpeechVoice(env,"en-IN"),"nova");
  assert.equal(defaultSpeechVoice({OPENAI_TTS_VOICE:"invalid"},"fr-CA"),"marin");
});

function stubSpeech(profile,requests){
  return isolated("tts.js",{
    "./src/brain/utils/voiceProfileLoader":{getTenantVoiceProfile:async()=>profile},
    "./src/brain/utils/accentShaper":{applyAccentShaping:x=>x},
    "./src/brain/utils/prosodyEngine":{applyProsody:x=>x},
    "./src/brain/utils/fillers":{injectFillers:x=>x},
    axios:{post:async()=>{throw Error("unexpected provider switch");}},
    openai:class{constructor(){this.audio={speech:{create:async request=>{
      requests.push(request);return {arrayBuffer:async()=>Buffer.alloc(960,30)};
    }}};}}
  },{OPENAI_API_KEY:"fixture"});
}

test("all dashboard locales and unmapped locales use OpenAI Marin with no override",async()=>{
  const html=readFileSync(join(__dirname,"../public/dashboard/voice.html"),"utf8");
  const locales=[...html.matchAll(/<option value="([a-z]{2,3}-[A-Z]{2})"/g)].map(m=>m[1]);
  assert.ok(locales.length>20);
  assert.match(html,/<option value="openai" selected>/);
  const requests=[],tts=stubSpeech(null,requests);
  for (const lang of new Set([...locales,"en-NG","sw-KE","ta-IN","fr-CA"])) {
    await tts.synthesizeSpeech("Test",lang,{tenantId:4});
    assert.equal(requests.at(-1).voice,"marin");
    assert.equal(requests.at(-1).model,"gpt-4o-mini-tts");
    assert.equal(requests.at(-1).response_format,"pcm");
  }
});

test("honor OpenAI voice choices without borrowing another provider's identifiers",async()=>{
  const requests=[];
  const tts=stubSpeech({tts_provider:"openai",voice_id:"cedar"},requests);
  await tts.synthesizeSpeech("Test","en-CA");
  await tts.synthesizeSpeech("Test","en-CA",{explicitVoiceId:"nova"});
  await tts.synthesizeSpeech("Test","en-CA",{previewDefault:true,outputFormat:"mp3_44100_128"});
  await stubSpeech({tts_provider:"elevenlabs",voice_id:"echo"},requests).synthesizeSpeech("Test","en-CA");
  assert.deepEqual(requests.map(x=>x.voice),["cedar","nova","marin","marin"]);
  assert.equal(requests[2].response_format,"mp3");
});

test("new profiles, empty profiles, partial updates and preview agree on provider",async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec("CREATE TABLE master_tenants(id integer PRIMARY KEY,preferred_lang text); INSERT INTO master_tenants VALUES (41,'en-CA')");
  await db.exec(readFileSync(join(__dirname,"../migrations/020_voice_profile_compatibility.sql"),"utf8"));
  const pool={async query(sql,args){const {rows}=await db.query(sql,Array.from(args));return {rows,rowCount:rows.length};}};
  const requests=[],secret="synthetic-test-only";
  const app=express();
  const router=isolated("src/routes/voice.js",{"../db/pool":pool,
    "../../tts":stubSpeech({tts_provider:"openai",voice_id:"nova"},requests)},{JWT_SECRET:secret});
  app.use("/api/voice",router);
  const server=app.listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const call=(path,body)=>fetch("http://127.0.0.1:"+server.address().port+"/api/voice/"+path,{
    headers:{authorization:"Bearer "+jwt.sign({tenant_id:41},secret),"content-type":"application/json"},
    method:body?"POST":"GET",body:body?JSON.stringify(body):undefined
  });
  const empty=await (await call("profile?language_code=en-CA")).json();
  assert.equal(empty.profile,null);
  assert.deepEqual(empty.defaults,{tts_provider:"openai",voice_id:"marin"});
  const save=async data=>(await (await call("profile",{language_code:"fr-CA",...data})).json()).profile;
  assert.equal((await save({})).tts_provider,"openai");
  await save({tts_provider:"elevenlabs",voice_id:"legacy"});
  const partial=await save({stability:0.7});
  assert.equal(partial.tts_provider,"elevenlabs");assert.equal(partial.voice_id,"legacy");
  assert.equal((await save({tts_provider:"OpenAI"})).voice_id,null);
  assert.equal((await save({language_code:"en-CA",voice_id:"cedar"})).tts_provider,"openai");
  const loader=isolated("src/brain/utils/voiceProfileLoader.js",{"../../db/pool":pool});
  assert.equal((await loader.getTenantVoiceProfile(41,"en-CA")).voice_id,"cedar");
  assert.equal((await loader.getTenantVoiceProfile(41,"fr-CA")).tts_provider,"openai");
  assert.equal((await loader.getTenantVoiceProfile(41,"en-IN")).tts_provider,"openai");
  const preview=await call("preview",{text:"Example",profile:{language_code:"en-CA",voice_id:null,tts_provider:"openai"}});
  assert.equal(preview.status,200);assert.equal(requests[0].voice,"marin");
  assert.equal((await call("preview",{text:"Example",profile:{tts_provider:"elevenlabs"}})).status,409);
  assert.equal(requests.length,1);
});
