"use strict";
const express=require("express");
const router=express.Router();
const ingressRateLimit=require("../security/ingressLimit").ingressLimit({max:120});

const Stripe=require("stripe");
const pool=require("../db/pool");
router.post("/webhook", ingressRateLimit, express.raw({ type: "application/json" }), async(req,res)=>{
 if(process.env.ACA_STRIPE_WEBHOOK_ENABLED!=="true" || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(503).json({received:false});
 let event;
 try {
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY);
  event=stripe.webhooks.constructEvent(req.body,req.headers["stripe-signature"],process.env.STRIPE_WEBHOOK_SECRET);
 } catch {return res.status(400).json({received:false});}
 try {
  const payload=JSON.stringify(event);
  const result=await pool.query(
   "WITH claimed AS (INSERT INTO public.aca_stripe_webhook_events(event_id,event_type,status,processed_at) VALUES ($1,$2,'processed',NOW()) ON CONFLICT (event_id) DO NOTHING RETURNING event_id) INSERT INTO public.aca_stripe_event_inbox(event_id,payload) SELECT event_id,$3::jsonb FROM claimed RETURNING event_id",
   [event.id,event.type,payload]
  );
  if(result.rowCount===0){
   // Stripe's pending delivery count can differ between deliveries of the same event.
   const prior=await pool.query(`SELECT (payload - 'pending_webhooks')=($2::jsonb - 'pending_webhooks') AS matches
     FROM public.aca_stripe_event_inbox WHERE event_id=$1`,[event.id,payload]);
   if(prior.rowCount!==1)return res.status(409).json({received:false,retry:true});
   if(prior.rows[0].matches!==true)return res.status(409).json({received:false});
  }
  return res.json({received:true,duplicate:result.rowCount===0});
 } catch {return res.status(500).json({received:false,retry:true});}
});
module.exports=router;
