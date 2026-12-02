'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {evaluateLanguageBatches}=require('../src/voice/languageQualification');
const item={tag:'en-CA',dimension:'recognition',caseId:'one',expected:'hello',observed:'hello'};
test('combines bounded batches without changing admission',()=>{const r=evaluateLanguageBatches([[item],[{...item,tag:'ta-IN',observed:'different'}]]);assert.equal(r.observations,2);assert.ok(r.locales.every(x=>x.admission==='unchanged'));});
test('rejects duplicate observation across batches and oversized batches',()=>{assert.throws(()=>evaluateLanguageBatches([[item],[item]]),/DUPLICATE_LANGUAGE_OBSERVATION/);assert.throws(()=>evaluateLanguageBatches(Array(101).fill([])),/INVALID_LANGUAGE_BATCHES/);});
