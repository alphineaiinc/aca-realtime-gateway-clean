"use strict";
const {timingSafeEqual,createHash}=require("node:crypto");
const {createWhatsAppIngress}=require("./whatsappIngress");
// Unmounted composition. Explicit synthetic enablement only; no production switch.
function createWhatsAppWebhook({syntheticEnabled=false,verifyToken,secret,store}={}){
 const router=require("express").Router();
 if(syntheticEnabled!==true)return router;
 if(typeof verifyToken!=="string"||verifyToken.length<32||typeof secret!=="string"||secret.length<32||typeof store?.lookupBinding!=="function"||typeof store?.recordInbound!=="function")throw Error("INVALID_FIXTURE_CONFIGURATION");
 const ingress=createWhatsAppIngress({enabled:true,secret,lookupBinding:store.lookupBinding,recordInbound:store.recordInbound});
 const digest=x=>createHash("sha256").update(x).digest();
 router.get("/",(req,res)=>{
  res.set("Cache-Control","no-store");
  const q=req.query;
  if(q["hub.mode"]!=="subscribe"||typeof q["hub.verify_token"]!=="string"||q["hub.verify_token"].length>256||!timingSafeEqual(digest(q["hub.verify_token"]),digest(verifyToken))||typeof q["hub.challenge"]!=="string"||!/^[0-9]{1,64}$/.test(q["hub.challenge"]))return res.sendStatus(403);
  return res.type("text/plain").send(q["hub.challenge"]);
 });
 router.post("/",require("express").raw({type:"application/json",limit:"64kb",inflate:false}),async(req,res)=>{
  res.set("Cache-Control","no-store");
  const r=await ingress(req.body,req.headers["x-hub-signature-256"]);
  // Do not acknowledge unsupported batches as accepted; no partial processing.
  return res.sendStatus(r.status==="recorded"||r.status==="duplicate"?200:r.status==="unavailable"?503:r.status==="unsupported"?422:403);
 });
 return router;
}
// Pure payload builder, no transport or credential input. Caller must obtain
// independent provider authorization before any future dispatch.
function buildTextPayload({recipient,text}={}){
 if(typeof recipient!=="string"||!/^[1-9][0-9]{6,14}$/.test(recipient)||typeof text!=="string"||!text.trim()||text.length>4096)throw Error("INVALID_MESSAGE");
 return {messaging_product:"whatsapp",recipient_type:"individual",to:recipient,type:"text",text:{preview_url:false,body:text}};
}
module.exports={createWhatsAppWebhook,buildTextPayload};
