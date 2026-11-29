"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{EventEmitter}=require("node:events");
const {attachAsteriskMedia}=require("../src/voice/asteriskMediaBridge");
test("admitted Asterisk media transports audio in both directions",async()=>{
 const {createSipGatewayAdapter}=require("../src/voice/sipGatewayAdapter");
 const {carrierCallIdentity}=require("../src/voice/carrierCallIdentity");
 const {readNoticePolicy}=require("../src/voice/voiceNoticePolicy");
 const env={ACA_VOICE_NOTICE_VERSION:"fixture-v1",ACA_VOICE_NOTICE_TEXT_BY_LANGUAGE:'{"en-GB":"Synthetic fixture"}'};
 const identity={carrier:"sip",accountId:"fixture",callId:"bridge",calledNumber:"+2348000000000"};
 const proof={completed:true,callKey:carrierCallIdentity(identity),policyDigest:readNoticePolicy(env).digest,tenantId:1,language:"en-GB",completedAt:Date.now()};
 let grant;
 const gateway=createSipGatewayAdapter({env,verifySignaling:async()=>identity,verifyMedia:async()=>identity,verifyNoticeCompletion:async()=>proof,
 lookupBinding:async()=>({active:true,tenantId:1}),store:{reserve:async x=>{grant=x;return true;},consume:async x=>grant.tokenHash===x.tokenHash}});
 const admitted=await gateway.consume("media",await gateway.issue("signal"));assert.ok(admitted);
 const socket=new EventEmitter();socket.readyState=1;socket.bufferedAmount=0;
 let sent,received,closed=0;socket.send=(b,o)=>{assert.equal(o.binary,true);sent=b};socket.close=()=>{};
 await assert.rejects(()=>attachAsteriskMedia({socket,admitted:{tenantId:1},onAudio(){},onClose(){}}),/ADMISSION_REQUIRED/);
 const bridge=await attachAsteriskMedia({socket,admitted,onAudio:b=>received=b,onClose:()=>closed++});
 await assert.rejects(()=>attachAsteriskMedia({socket,admitted,onAudio(){},onClose(){}}),/ADMISSION_REQUIRED/);
 const audio=Buffer.alloc(160,255),control=event=>socket.emit("message",Buffer.from(JSON.stringify(event)),false);
 assert.equal(bridge.sendAudio(audio),false);
 control({event:"MEDIA_START",format:"ulaw",optimal_frame_size:160});
 socket.emit("message",audio,true);assert.deepEqual(received,audio);
 assert.equal(bridge.sendAudio(audio),true);assert.deepEqual(sent,audio);
 control({event:"MEDIA_XOFF"});assert.equal(bridge.sendAudio(audio),false);
 control({event:"MEDIA_XON"});assert.equal(bridge.sendAudio(audio),true);
 socket.emit("message",Buffer.alloc(161),true);assert.equal(closed,1);
 assert.equal(bridge.sendAudio(audio),false);
});
