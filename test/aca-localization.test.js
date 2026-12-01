"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { classifyVoiceLocale, requireVoiceCapability } = require("../src/voice/voiceLocale");
const { createTenantResolver } = require("../src/voice/tenantResolver");
const { createOfflineLanguageEvaluation } = require("../src/voice/offlineLanguageEvaluation");
const { buildExtractorPrompt } = require("../src/voice/workflowExtractor");

const schema = {
  cluster_id: "fixture", version: 1,
  slot_definitions: { date: { type: "date" }, time: { type: "time" }, phone: { type: "phone" }, place: { type: "string" } },
  intents: [{ intent: "appointment", required_slots: ["date","time","phone","place"], optional_slots: [],
    confirmation_slots: ["date","time","phone","place"] }],
  intake_profile: { required: ["date","time","phone","place"], optional: [],
    slotQuestions: { date: "Which date?", time: "Which time?", phone: "Which number?", place: "Which branch?" } },
};

function isolatedModule(file, dependencies) {
  const filename = path.join(__dirname, "..", file);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module, __dirname: path.dirname(filename), __filename: filename, console,
    process: { env: {} }, require: id => {
      if (Object.hasOwn(dependencies, id)) return dependencies[id];
      throw Error("Unexpected dependency: " + id);
    },
  });
  return module.exports;
}

test("versioned registry preserves protected and unknown metadata without writes", () => {
  const raw = JSON.stringify({ languages: {"en-NG":"English","pcm-NG":"Pidgin","en-US":"English"},
    voiceEvaluationOnly: {"en-NG":"Offline","pcm":"Offline"}, futurePolicy: { protected: true } });
  let writeAttempts = 0;
  const fakeFs = { readFileSync: () => raw, writeFileSync() { writeAttempts++; throw Error("synthetic disk failure"); } };
  const loader = isolatedModule("src/brain/utils/langLoader.js", {"node:fs":fakeFs,"node:path":path});
  assert.equal(loader.registerLanguage("EN-us"), false);
  assert.throws(() => loader.registerLanguage("de-DE", "__proto__"), /READ_ONLY/);
  for (const invalid of ["__proto__", "constructor", "en_NG", "en-US-u-nu-latn", null]) {
    assert.throws(() => loader.registerLanguage(invalid), /INVALID_LOCALE/);
  }
  assert.equal(loader.loadRegistry().voiceEvaluationOnly.pcm, "Offline");
  assert.equal(Object.getPrototypeOf(loader.loadLanguages()), null);
  assert.equal(Object.isFrozen(loader.loadLanguages()), true);
  assert.equal(JSON.parse(raw).futurePolicy.protected, true);
  assert.equal(writeAttempts, 0);
});

test("malformed or policy-stripped registry fails closed", () => {
  for (const raw of ["{", '{"languages":{"en-NG":"English","pcm-NG":"Pidgin"}}',
    '{"languages":{"__proto__":"bad"},"voiceEvaluationOnly":{"en-NG":"Offline","pcm":"Offline"}}']) {
    const loader = isolatedModule("src/brain/utils/langLoader.js", {"node:fs":{readFileSync:()=>raw},"node:path":path});
    assert.throws(() => loader.parseRegistry(raw));
    const policy = isolatedModule("src/voice/voiceLocale.js", {"../brain/utils/langLoader":loader});
    assert.throws(() => policy.requireVoiceCapability("en-US", "recognition"), /UNVERIFIED/);
    assert.throws(() => policy.requireVoiceCapability("en-US", "synthesis"), /UNVERIFIED/);
  }
});

test("canonical tags keep recognition, synthesis and catalogue membership separate", () => {
  assert.equal(requireVoiceCapability("EN-gb","recognition"),"en-GB");
  assert.equal(requireVoiceCapability("en-US","recognition"),"en-US");
  assert.equal(classifyVoiceLocale("ta-IN").synthesis,true);
  assert.equal(classifyVoiceLocale("ta-IN").recognition,false);
  assert.equal(classifyVoiceLocale("tl-PH").tag,"fil-PH");
  for (const locale of ["en-NG","en-Latn-NG","en-NG-u-nu-latn","pcm","PCM-ng","pcm-Latn-GB","tl-PH",
    "en-Latn-US","en-US-u-nu-latn","en_US","zz-QQ","",{}]) {
    assert.throws(() => requireVoiceCapability(locale,"recognition"), /UNVERIFIED/);
    assert.throws(() => requireVoiceCapability(locale,"synthesis"), /UNVERIFIED/);
  }
  assert.equal(classifyVoiceLocale("en-Latn-NG").evaluationOnly,true);
  assert.equal(classifyVoiceLocale("pcm-Latn-GB").evaluationOnly,true);
});

test("pinned tenant locale reaches the workflow prompt and rejects unverified routing", async () => {
  let mappings = 0;
  const resolve = preferred_lang => createTenantResolver({ query: async sql => {
    if (sql.includes("tenant_phone_numbers")) return {rows:[{tenant_id:3,is_active:true,preferred_lang}]};
    mappings++;
    return {rows:[{workflow_id:"fixture",workflow_version:1,is_active:true,definition_active:true,schema_json:schema}]};
  } })({calledNumber:"+12025550101",callSid:"synthetic"});
  for (const locale of ["en_NG","en-NG","pcm-NG","en-US-x-demo","zz-QQ",""]) {
    assert.deepEqual(await resolve(locale),{ok:false,reason:"VOICE_LOCALE_UNVERIFIED"});
  }
  assert.equal(mappings,0);
  const routing = await resolve("FR-ca");
  assert.equal(routing.languageCode,"fr-CA");
  assert.equal(Object.isFrozen(routing),true);
  const prompt = buildExtractorPrompt({clusterId:"fixture",clusterSchema:schema,locale:routing.languageCode,
    session:{},utterance:"synthetic"});
  assert.equal(JSON.parse(prompt.at(-1).content).locale,"fr-CA");
});

test("malformed and evaluation locales never initialize STT or TTS provider clients", async () => {
  let clients = 0;
  class Client { constructor() { clients++; throw Error("Provider reached"); } }
  const stt = isolatedModule("src/brain/utils/sttGoogle.js", {
    "../../voice/voiceLogger":{operationalConsole:console},"@google-cloud/speech":{SpeechClient:Client},
    "../../voice/voiceLocale":{requireVoiceCapability},
  });
  const tts = isolatedModule("tts.js", {"./src/voice/voiceLogger":{operationalConsole:{log(){},warn(){}}},
    "axios":{},"openai":Client,"path":path,"./src/security/elevenLabsRequest":{},"./src/voice/voiceLocale":{requireVoiceCapability}});
  for (const languageCode of ["en-NG","pcm-NG","en_NG","zz-QQ"]) {
    assert.throws(() => stt.createStreamingTranscriber({languageCode}), /UNVERIFIED/);
    await assert.rejects(stt.transcribeMulaw(Buffer.from([0]),{languageCode}), /UNVERIFIED/);
    await assert.rejects(tts.synthesizeSpeech("synthetic",languageCode), /UNVERIFIED/);
  }
  assert.equal(clients,0);
});

const extract = (slot_updates, more = {}) => ({intent:"appointment",intent_confidence:0.95,slot_updates,...more});
const fixtureSlots = {date:"2026-12-03",time:"10:00",phone:"+2348000000001",place:"Ikeja"};
function evaluator(locale, tenantId = 1, sessionId = "fixture") {
  const evaluate = createOfflineLanguageEvaluation({locale,tenantId,sessionId,schema});
  return (transcript,extraction,extra = {}) => evaluate({tenantId,sessionId,transcript,extraction,...extra});
}

test("Nigerian English simulated transcripts capture appointment details after clarification", () => {
  const turn = evaluator("en-NG");
  assert.equal(turn("I'd like to book at your Ikeja branch.",extract({place:"Ikeja"})).locale,"en-NG");
  assert.equal(turn("Thursday morning, I think.",extract({date:"2026-12-03"}),{uncertain:true}).status,"clarify");
  const result = turn("Thursday, 3 December at ten. My number is plus two three four eight zero zero zero zero zero zero zero zero one.",extract(fixtureSlots));
  assert.equal(result.status,"review_details");
  assert.equal(result.slots.place,"Ikeja");
  assert.equal(result.slots.phone,"+2348000000001");
  assert.equal(turn("Yes",null,{uncertain:true}).status,"clarify");
  assert.equal(turn("Yes").status,"confirmed_fixture");
  assert.equal(turn("Yes").status,"clarify");
});

test("Pidgin mixed-language fixture turns collect, correct and refuse ambiguous confirmation", () => {
  const turn = evaluator("PCM-ng");
  assert.equal(turn("I wan book appointment.",extract({place:"Ikeja"})).status,"collect_details");
  assert.equal(turn("Tomorrow morning go work for me.",extract({}, {intent_confidence:0.45})).status,"clarify");
  assert.equal(turn("Make e be ten.",extract({time:"10:00"})).status,"collect_details");
  assert.equal(turn("No be that time I talk. I mean eleven.",extract({}, {slot_corrections:{time:"11:00"}})).slots.time,"11:00");
  const review = turn("Thursday, and please use my number.",extract({date:fixtureSlots.date,phone:fixtureSlots.phone}));
  assert.equal(review.status,"review_details");
  assert.equal(review.slots.time,"11:00");
  assert.equal(review.locale,"pcm-NG");
  assert.equal(turn("Na so.",extract(fixtureSlots)).status,"clarify_confirmation");
  assert.equal(turn("No, I no agree.").status,"clarify_confirmation");
  assert.equal(turn("No").status,"declined");
  assert.equal(turn("Yes").status,"clarify");
  assert.equal(turn("Abeg, make I talk to person.",extract({}, {handoff_required:true})).status,"staff_review");
});

test("tenant, session and caller language correction cannot replace trusted evaluation scope", () => {
  const a = evaluator("pcm-NG");
  const b = evaluator("en-NG",2,"other");
  assert.equal(a("appointment",extract(fixtureSlots)).status,"review_details");
  assert.equal(a("yes",null,{tenantId:2}).status,"denied");
  assert.equal(a("yes",null,{sessionId:"other"}).status,"denied");
  assert.equal(a("I mean English, please.",null,{requestedLocale:"en-GB"}).status,"clarify_language");
  assert.equal(a("I mean another language",null,{requestedLocale:"zz-QQ"}).status,"clarify_language");
  assert.equal(b("Yes").status,"clarify");
  assert.equal(a("Yes",null,{requestedLocale:"PCM-ng"}).locale,"pcm-NG");
  assert.equal(b("Unsupported item",extract({}, {intent:"transfer_money"})).status,"clarify");
});
