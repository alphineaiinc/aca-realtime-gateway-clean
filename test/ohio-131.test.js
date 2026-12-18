'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const sessions = new Map();
const noop = () => {};
const fixtures = {
  './voiceSessionStore': {getSession: sid => sessions.get(sid)},
  './voiceLogger': {operationalConsole:{log:noop,warn:noop,error:noop}, logEvent:noop,logDecision:noop,logError:noop},
  './clusterSchemaLoader': {validateWorkflowSchema:v=>v}
};
const load = Module._load;
Module._load = function(name,parent,...args) {
  if (parent?.filename.endsWith('/sessionController.js') && name.startsWith('.') &&
      !['./tenantResolver','./informationTurn','./stateMachine'].includes(name)) return fixtures[name] || {};
  return fixtures[name] || load.call(this,name,parent,...args);
};
const {createTenantResolver}=require('../src/voice/tenantResolver');
const {handleTranscriptFinal,handleCallerTurn,handleProcessingResult}=require('../src/voice/sessionController');
Module._load = load;
async function setup(id,locale='en-CA') {
  const callSid='CAfixture'+id;
  const calledNumber='+14165550'+id;
  const query=async(sql,[key])=>{
    if (sql.includes('tenant_phone_numbers') && key===calledNumber) {
      return {rows:[{tenant_id:id,is_active:true,preferred_lang:locale,region:null}]};
    }
    assert.equal(key,id);
    return {rows:[{workflow_id:'test',workflow_version:1,is_active:true,definition_active:true,schema_json:{cluster_id:'test',version:1}}]};
  };
  const routingContext=await createTenantResolver({query})({calledNumber,callSid,accountSid:'ACfixture'+id});
  assert.equal(routingContext.tenantId,id);
  assert.equal(Object.isFrozen(routingContext),true);
  sessions.set(callSid,{callSid,state:'listening',slots:{},lastAskedSlot:'date',confirmationBlocked:true,routingContext});
  return routingContext;
}
async function speak(route,transcript){
  const {callSid}=route;
  assert.equal(handleTranscriptFinal(callSid,transcript)?.shouldProcess,true);
  const turn=await handleCallerTurn({callSid,transcript,meta:{routingContext:route}});
  assert.equal(turn.replyType,'information');
  assert.equal(turn.tenantId,route.tenantId);
  assert.equal(turn.clusterId,route.clusterId);
  const out=handleProcessingResult(callSid,turn);
  assert.equal(out.shouldSpeak,true);
  assert.equal(out.replyText,turn.replyText);
  const session=sessions.get(callSid);
  assert.deepEqual(session.slots,{});
  assert.equal(session.lastAskedSlot,'date');
  assert.equal(session.routingContext,route);
  return out.replyText;
}
for(const [phrase,expected] of [
  ['hello can you hear me',/hear you/i],
  ['what is your business hours',/verified hours/i],
  ['what is your business',/automated assistant/i],
  ['what services do you offer',/confirmed list/i]
]) test(phrase,async()=>assert.match(await speak(await setup(1234),phrase),expected));
test('repeated questions survive interleaved tenants',async()=>{
  const a=await setup(1235),b=await setup(1236);
  const answer=await speak(a,'are you open today?');
  await speak(b,'who is this?');
  assert.equal(await speak(a,'are you open today?'),answer);
  assert.equal(sessions.get(b.callSid).lastCallerText,'who is this?');
});
test('reject mismatched, copied and overwritten contexts before answering',async()=>{
  const a=await setup(1237), b=await setup(1238);
  for (const meta of [{routingContext:b},{routingContext:{...a}},{tenantId:b.tenantId},{businessId:2}]) {
    const res=await handleCallerTurn({callSid:a.callSid,transcript:'hello',meta});
    assert.equal(res.shouldSpeak,false);
    assert.equal(res.replyType,'routing_error');
  }
  sessions.get(a.callSid).routingContext=b;
  assert.equal((await handleCallerTurn({callSid:a.callSid,transcript:'hello'})).replyType,'routing_error');
});
test('compound requests and unsupported locales do not short circuit the workflow',()=>{
  const {informationTurn}=require('../src/voice/informationTurn');
  assert.equal(informationTurn('hello book an appointment','en-CA'),null);
  assert.equal(informationTurn('are you open and can I book','en'),null);
  assert.equal(informationTurn('hello','fr-CA'),null);
});

// Exercise the draft's actual closures without opening a socket or calling a provider.
const vm=require('node:vm');
const code=require('node:fs').readFileSync(require.resolve('../src/routes/twilio'),'utf8');
async function harness(id){
  const route=await setup(id);
  const session=sessions.get(route.callSid);
  session.workflowStatus='ready_for_confirmation';
  session.lastAskedSlot='phone';
  const queue=[],replies=[];
  const context=vm.createContext({
    inputVersion:1,pendingVersion:1,guard:{closed:false},routingReady:true,streamActive:true,
    ws:{__pendingVoiceTranscript:'hello can you hear me',__routingMeta:Object.freeze({routingContext:route}),__capturingPhone:true,__phoneDigits:'416'},
    activeCallSid:route.callSid,activeStreamSid:'stream',tenantId:route.tenantId,tenantLangCode:route.languageCode,
    console:{log:noop,error:noop},informationTurn:require('../src/voice/informationTurn').informationTurn,
    getCurrentSession:()=>session,normalizeIncomingVoiceText:s=>s||'',normalizePhoneDigits:()=>'',
    shouldWaitForMoreSpeech:()=>false,isPlaybackLocked:()=>false,isMeaningfulVoiceUtterance:s=>s.length>=3,
    pushTwilioDebug:noop,handleTranscriptFinal,handleCallerTurn,handleProcessingResult,normalizeVoiceReply:s=>s,
    synthesizeAndSendReply:async(...args)=>{replies.push(args[5]);return true},
    resetPhoneCapture:w=>{w.__phoneDigits=''},clearPendingVoiceTurn:noop,setTimeout:cb=>queue.push(cb),
    cancelSpeech:noop,getOpenExpectedSlot:()=>'appointment_type'
  });
  const dispatch=vm.runInContext('('+code.slice(code.indexOf('async function dispatchPendingVoiceTurn() {'),code.indexOf('  async function onMessage(msg, isBinary = false)')).trim()+')',context);
  context.dispatchPendingVoiceTurn=dispatch;
  const onFinal=vm.runInContext('('+code.slice(code.indexOf('  onFinal: (text) => {')+'  onFinal: '.length,code.indexOf('  onSpeechStart: () => {')).trim().replace(/,$/,'')+')',context);
  return {dispatch,context,replies,queue,onFinal};
}
test('dispatch keeps a partial phone number across a line check',async()=>{
  const {dispatch,context,replies}=await harness(1241);
  await dispatch();
  assert.match(replies[0],/hear you/i);
  assert.equal(context.ws.__phoneDigits,'416');
});
test('dispatch drains the newer question once after overlap',async()=>{
  const {dispatch,context,replies,queue}=await harness(1242);
  const first=dispatch();
  context.inputVersion++;
  context.pendingVersion++;
  context.ws.__pendingVoiceTranscript='what is your business hours';
  await dispatch();
  await first;
  assert.equal(queue.length,1);
  queue.shift()();
  await new Promise(setImmediate);
  assert.equal(replies.length,1);
  assert.match(replies[0],/verified hours/i);
});
test('dispatch accepts a two-letter greeting',async()=>{
  const {dispatch,context,replies}=await harness(1243);
  context.ws.__pendingVoiceTranscript='hi';
  await dispatch();
  assert.match(replies[0],/hear you/i);
});
test('dispatch keeps a standalone question separate from a pending slot',async()=>{
  const {context,onFinal,queue,replies}=await harness(1244);
  context.ws.__pendingVoiceTranscript='repair';
  onFinal('what is your business hours');
  assert.equal(context.ws.__pendingVoiceTranscript,'what is your business hours');
  await queue.shift()();
  assert.match(replies[0],/verified hours/i);
});

test('an hours question cannot become part of the next service answer', async () => {
  const {context,onFinal}=await harness(1245);
  context.ws.__pendingVoiceTranscript='what are your hours';
  onFinal('tire repair');
  assert.equal(context.ws.__pendingVoiceTranscript,'tire repair');
});

test('a shorter hours repeat stays separate from a booking', async () => {
  const route=await setup(1246);
  assert.match(await speak(route,'Business hours?'),/verified hours/i);
  assert.match(await speak(route,'Your hours please'),/verified hours/i);
  assert.equal(require('../src/voice/informationTurn').informationTurn('business hours and book a visit','en'),null);
});

test('English service clarification fits the default voice reply budget', async () => {
  const reply=await speak(await setup(1247),'What services do you offer?');
  assert.ok(reply.length<=80);
  assert.match(reply,/\?$/);
});
