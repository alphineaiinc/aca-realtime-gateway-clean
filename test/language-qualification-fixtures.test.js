'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {evaluateLanguageQualification}=require('../src/voice/languageQualification');
const fixture=(tag,dimension,expected,observed,caseId='case1')=>({tag,dimension,caseId,expected,observed});
test('offline comparisons across scripts retain mismatches and unknown dimensions without admission',()=>{
 const r=evaluateLanguageQualification([
  fixture('hi-IN','recognition','नमस्ते','नमस्ते'),fixture('ta-IN','synthesis','வணக்கம்','வணக்கம்'),
  fixture('ar-SA','accent','مرحبا','مرحب'),fixture('ja-JP','mixedLanguage','予約 ABC','予約 ABC'),
  fixture('es-ES','criticalSlots','15:30','15:03'),fixture('fr-CA','workflow','confirmé','confirmé'),
  fixture('pcm-NG','recognition','How you dey?','', 'case2')]);
 assert.equal(r.basis,'unverified_offline_fixture_comparison');assert.equal(r.observations,7);
 const get=tag=>r.locales.find(x=>x.tag===tag);
 assert.deepEqual(get('hi-IN').checks.recognition,{matches:1,mismatches:0});
 assert.deepEqual(get('ar-SA').checks.accent,{matches:0,mismatches:1});
 assert.deepEqual(get('es-ES').checks.criticalSlots,{matches:0,mismatches:1});
 assert.deepEqual(get('pcm-NG').checks.recognition,{matches:0,mismatches:1});
 assert.equal(get('zh-CN').checks.recognition,'unverified');
 assert.ok(r.locales.every(x=>x.qualification==='unverified'&&x.admission==='unchanged'));
 assert.ok(!JSON.stringify(r).includes('नमस्ते'));
});
test('rejects unknown locales, unsupported dimensions and duplicate observations',()=>{
 const a=fixture('fr-CA','recognition','bonjour','bonjour');
 assert.throws(()=>evaluateLanguageQualification([a,a]),/DUPLICATE_LANGUAGE_OBSERVATION/);
 assert.throws(()=>evaluateLanguageQualification([fixture('zz-ZZ','recognition','x','x')]),/INVALID_LANGUAGE_OBSERVATION/);
 assert.throws(()=>evaluateLanguageQualification([fixture('fr-CA','activation','x','x')]),/INVALID_LANGUAGE_OBSERVATION/);
 assert.throws(()=>evaluateLanguageQualification([fixture('fr-CA','recognition','', '')]),/INVALID_LANGUAGE_OBSERVATION/);
});
