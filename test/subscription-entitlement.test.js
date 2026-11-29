"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {createEntitlementGate,inactiveGate}=require("../src/brain/subscriptionEntitlement");
const now=1700000000000;
const policies=[{tenantId:1,subscriptionId:"sub_one",priceId:"price_one"}];
const valid=()=>({id:"sub_one",object:"subscription",customer:"cus_one",livemode:true,status:"active",cancel_at_period_end:false,items:{has_more:false,data:[{price:{id:"price_one"},quantity:1,current_period_end:now/1000+60}]}});
const query=async(sql,args)=>{assert.match(sql,/tenant_id=\$1/);assert.deepEqual(args,[1]);return {rows:[{stripe_customer_id:"cus_one"}]}};
const gate=(retrieve=async()=>valid(),extra={})=>createEntitlementGate({query,retrieve,policies,enabled:true,now:()=>now,...extra});
test("disabled default and absent policy never call provider",async()=>{
 assert.equal((await inactiveGate(1)).allowed,false);
 const deny=createEntitlementGate({query,retrieve:()=>{throw Error("unexpected")},policies});
 assert.equal((await deny(1)).reason,"disabled");
 assert.equal((await gate()(2)).reason,"unconfigured");
});
test("fresh trusted matching active subscription grants only scoped decision",async()=>{
 assert.deepEqual(await gate()(1),{allowed:true,reason:"verified_active_period"});
});
test("lifecycle, tenant, mode and pricing mismatches deny",async()=>{
 for(const patch of [{status:"trialing"},{status:"past_due"},{status:"unpaid"},{status:"canceled"},{status:"paused"},{customer:"cus_other"},{id:"sub_other"},{livemode:false},{account:"acct_other"},{cancel_at_period_end:true},{pause_collection:{}},{items:{has_more:true,data:[]}},{items:{has_more:false,data:[{price:{id:"price_other"},quantity:1,current_period_end:now/1000+60}]}},{items:{has_more:false,data:[{price:{id:"price_one"},quantity:1,current_period_end:now/1000}]}}]){
 assert.equal((await gate(async()=>({...valid(),...patch}))(1)).allowed,false);
 }
});
test("provider failure, slow retrieval and changed identity deny",async()=>{
 assert.equal((await gate(async()=>{throw Error("offline")})(1)).allowed,false);
 let clock=now;assert.equal((await gate(async()=>{clock+=5001;return valid()},{now:()=>clock})(1)).allowed,false);
 let reads=0;assert.equal((await gate(async()=>valid(),{query:async()=>({rows:[{stripe_customer_id:++reads===1?"cus_one":"cus_other"}]})})(1)).allowed,false);
 assert.throws(()=>createEntitlementGate({policies:[...policies,...policies]}),/INVALID_ENTITLEMENT_POLICY/);
});
