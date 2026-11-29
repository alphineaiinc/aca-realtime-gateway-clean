"use strict";
// Internal, inactive-by-default entitlement decision. No event observation
// alone grants access. A trusted server-owned policy and fresh provider
// retrieval must agree with the durable customer identity.
function createEntitlementGate({query,retrieve,policies=[],enabled=false,now=Date.now}={}){
 const rules=new Map();
 for(const p of policies){
  if(!Number.isSafeInteger(p.tenantId)||p.tenantId<=0||!/^sub_[A-Za-z0-9]+$/.test(p.subscriptionId)||!/^price_[A-Za-z0-9]+$/.test(p.priceId)||rules.has(p.tenantId))throw Error("INVALID_ENTITLEMENT_POLICY");
  rules.set(p.tenantId,Object.freeze({subscriptionId:p.subscriptionId,priceId:p.priceId}));
 }
 return async function authorize(tenantId){
  const deny=reason=>Object.freeze({allowed:false,reason});
  if(enabled!==true)return deny("disabled");
  if(!Number.isSafeInteger(tenantId)||tenantId<=0||!rules.has(tenantId)||typeof retrieve!=="function"||typeof query!=="function")return deny("unconfigured");
  const rule=rules.get(tenantId);
  try{
   const {rows}=await query("SELECT stripe_customer_id FROM public.aca_stripe_customer_identity WHERE tenant_id=$1 AND livemode=true",[tenantId]);
   if(rows.length!==1||!/^cus_[A-Za-z0-9]+$/.test(rows[0].stripe_customer_id))return deny("identity_unverified");
   const customer=rows[0].stripe_customer_id;
   const start=now();const s=await retrieve(rule.subscriptionId);const end=now();
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<start||end-start>5000)return deny("stale_retrieval");
   if(!s||s.id!==rule.subscriptionId||s.object!=="subscription"||s.customer!==customer||s.livemode!==true||s.account||s.status!=="active"||s.pause_collection||s.cancel_at_period_end!==false)return deny("subscription_ineligible");
   const items=s.items;
   if(!items||items.has_more!==false||!Array.isArray(items.data)||items.data.length!==1)return deny("price_unverified");
   const item=items.data[0];
   if(item?.price?.id!==rule.priceId||item.quantity!==1||!Number.isSafeInteger(item.current_period_end)||item.current_period_end*1000<=end)return deny("price_or_period_invalid");
   const check=await query("SELECT stripe_customer_id FROM public.aca_stripe_customer_identity WHERE tenant_id=$1 AND livemode=true",[tenantId]);
   const final=now();
   if(check.rows.length!==1||check.rows[0].stripe_customer_id!==customer||!Number.isSafeInteger(final)||final<end||final-start>5000||item.current_period_end*1000<=final)return deny("identity_or_period_changed");
   return Object.freeze({allowed:true,reason:"verified_active_period"});
  }catch{return deny("verification_unavailable");}
 };
}
// No live provider client or policy is configured by this module.
const inactiveGate=createEntitlementGate();
module.exports={createEntitlementGate,inactiveGate};
