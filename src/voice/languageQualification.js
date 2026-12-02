"use strict";
// Offline inventory, never an admission authority. Evidence must be verified separately.
const {loadRegistry}=require('../brain/utils/langLoader');
const {classifyVoiceLocale}=require('./voiceLocale');
const dimensions=Object.freeze(['recognition','synthesis','accent','mixedLanguage','criticalSlots','workflow']);
function planLanguageQualification(){
  const {languages}=loadRegistry();
  const entries=Object.keys(languages).sort();
  if (!entries.length) throw Error('LANGUAGE_REGISTRY_UNAVAILABLE');
  return entries.map(tag=>{
    const c=classifyVoiceLocale(tag);
    return {tag,label:languages[tag],registered:c.registered,configured:{recognition:c.recognition,synthesis:c.synthesis},evaluationOnly:c.evaluationOnly,checks:Object.fromEntries(dimensions.map(k=>[k,'unverified'])),qualification:'unverified',admission:'unchanged'};
  });
}
// Compare offline fixture observations, not provider capabilities or acoustic certification.
// Deliberately do not retain raw expected/observed text or change live admission.
function evaluateLanguageQualification(observations){
  if (!Array.isArray(observations) || observations.length>10000) throw Error('INVALID_LANGUAGE_OBSERVATIONS');
  const plan=planLanguageQualification();
  const byTag=new Map(plan.map(entry=>[entry.tag,entry]));
  const seen=new Set();
  for (const item of observations){
    if (!item || typeof item!=='object' || !byTag.has(item.tag) || !dimensions.includes(item.dimension) ||
        typeof item.caseId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(item.caseId) ||
        typeof item.expected!=='string' || !item.expected.length || item.expected.length>4096 ||
        typeof item.observed!=='string' || item.observed.length>4096) throw Error('INVALID_LANGUAGE_OBSERVATION');
    const key=JSON.stringify([item.tag,item.dimension,item.caseId]);
    if (seen.has(key)) throw Error('DUPLICATE_LANGUAGE_OBSERVATION');
    seen.add(key);
    const entry=byTag.get(item.tag);
    const check=entry.checks[item.dimension]==='unverified'?{matches:0,mismatches:0}:entry.checks[item.dimension];
    check[item.expected===item.observed?'matches':'mismatches']++;
    entry.checks[item.dimension]=check;
  }
  return {basis:'unverified_offline_fixture_comparison',observations:seen.size,locales:plan};
}
// Combine offline fixture batches with a global duplicate and size boundary.
function evaluateLanguageBatches(batches){
  if (!Array.isArray(batches) || batches.length>100) throw Error('INVALID_LANGUAGE_BATCHES');
  const observations=[];
  for (const batch of batches){
    if (!Array.isArray(batch) || batch.length>10000-observations.length) throw Error('INVALID_LANGUAGE_BATCHES');
    for (const item of batch) observations.push(item);
  }
  return evaluateLanguageQualification(observations);
}
module.exports={planLanguageQualification,evaluateLanguageQualification,evaluateLanguageBatches};
