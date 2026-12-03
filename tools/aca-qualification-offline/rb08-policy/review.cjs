'use strict';
// Offline RB08 evidence reconciliation only. No database or network access.
// Source: b5d3aa3204576b7415663cca4214c0b76a468d47 (unchanged runtime in 2ac55b4c).
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const roles=['aca_product_runtime','aca_product_acceptance','aca_financial_meter','aca_financial_pricer','aca_financial_closer','aca_financial_settlement','aca_marketplace_issuer','aca_marketplace_resource'];
const financial={
 aca_financial_meter:{table:{aca_billable_usage_keys:['SELECT','INSERT'],aca_usage_reconciliation:['SELECT','INSERT'],analytics_events:['SELECT','INSERT'],aca_invoice_periods:['SELECT']},sequence:{analytics_events_id_seq:['USAGE']}},
 aca_financial_pricer:{table:{aca_period_pricing:['SELECT','INSERT']},sequence:{}},
 aca_financial_closer:{table:{analytics_events:['SELECT'],aca_period_pricing:['SELECT'],aca_invoice_periods:['SELECT','INSERT'],billing_invoices:['SELECT','INSERT']},sequence:{billing_invoices_id_seq:['USAGE']}}
};
// Exact column requirements of reconcileOne in stripeReconciliation.js.
const invoiceContract={
 aca_stripe_event_inbox:{SELECT:['event_id','payload','provider_account','reconciled_at','created_at'],UPDATE:['reconciled_at','reconciliation_outcome']},
 aca_stripe_invoice_bindings:{SELECT:['stripe_invoice_id','stripe_customer_id','amount_cents','livemode','provider_account','currency','invoice_id','tenant_id']},
 billing_invoices:{SELECT:['id','tenant_id','amount_usd','status'],UPDATE:['status','paid_at','payment_method','payment_reference']},
 aca_billing_notification_outbox:{SELECT:['event_id'],INSERT:['event_id','invoice_id','tenant_id']}
};
const same=(a,b)=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
function invoiceCompatibility(rows){
 const cols=new Map(rows.filter(r=>r[0]==='column'&&r[1]==='aca_financial_settlement'&&r[2]==='public').map(r=>[r[3]+'.'+r[4],r[5]]));
 const missing=[],denied=[]; let required=0;
 for(const [table,operations] of Object.entries(invoiceContract))for(const [op,names] of Object.entries(operations))for(const name of names){
  required++;const key=table+'.'+name;
  if(!cols.has(key))missing.push(key+':'+op);else if(!cols.get(key).includes(op))denied.push(key+':'+op);
 }
 return {required,missing,denied,status:missing.length||denied.length?'HOLD':'MATCH'};
}
function review(rows){
 const widths={database:7,database_acl:6,membership:5,membership_edge:8,schema:5,table:9,column:6,function:7,sequence:5,policy:9};
 const seen=new Set(); const domains=['database','schema','table','column','function','sequence'];
 const keys={database:3,database_acl:5,membership:3,membership_edge:5,schema:3,table:4,column:5,function:5,sequence:4,policy:4};
 for(const r of rows){
  if(!Array.isArray(r)||!Object.hasOwn(widths,r[0])||r.length!==widths[r[0]])throw Error('INVALID_ROW');
  if(domains.includes(r[0])&&!roles.includes(r[1]))throw Error('UNEXPECTED_ROLE');
  const key=JSON.stringify(r.slice(0,keys[r[0]]));if(seen.has(key))throw Error('DUPLICATE_ROW');seen.add(key);
  if(['table','column','sequence'].includes(r[0])&&(!Array.isArray(r.at(-1))||r.at(-1).some(x=>typeof x!=='string')))throw Error('INVALID_PRIVILEGE');
 }
 for(const domain of domains){
  const sets=roles.map(role=>rows.filter(r=>r[0]===domain&&r[1]===role).map(r=>JSON.stringify(r.slice(2,keys[domain]))));
  if(!sets[0].length||sets.some(s=>!same(s,sets[0])))throw Error('INCOMPLETE_ROLE_DOMAIN');
 }
 const draftMismatches=[];
 for(const [role,policy] of Object.entries(financial))for(const domain of ['table','sequence']){
  const observed=rows.filter(r=>r[0]===domain&&r[1]===role);const remaining=new Set(Object.keys(policy[domain]));
  for(const r of observed){const allowed=r[2]==='public'&&Object.hasOwn(policy[domain],r[3])?policy[domain][r[3]]:[];if(r[2]==='public')remaining.delete(r[3]);if(!same(r.at(-1),allowed))draftMismatches.push(role+':'+domain);}
  for(const _ of remaining)draftMismatches.push(role+':missing_'+domain);
 }
 const acceptanceDirect=rows.filter(r=>['table','column','sequence'].includes(r[0])&&r[1]==='aca_product_acceptance'&&r.at(-1).length).length;
 const resourceCodeAccess=rows.filter(r=>['table','column'].includes(r[0])&&r[1]==='aca_marketplace_resource'&&r[2]==='public'&&r[3]==='aca_marketplace_oauth_codes'&&r.at(-1).length).length;
 const ddl=rows.filter(r=>(r[0]==='database'&&r[4]===true)||(r[0]==='schema'&&r[4]===true)||(r[0]==='table'&&(r[7]===true||r[8].some(p=>['TRUNCATE','TRIGGER','MAINTAIN'].includes(p))))).length;
 const tables=new Set(rows.filter(r=>r[0]==='table'&&r[2]==='public').map(r=>r[3]));
 const candidateTablesMissing=['aca_stripe_provider_authority','aca_stripe_subscription_lifecycle'].filter(x=>!tables.has(x));
 return {records:rows.length,draftFinancialTableSequenceMismatches:draftMismatches.length,acceptanceDirect,resourceCodeAccess,ddl,invoiceCompatibility:invoiceCompatibility(rows),candidateTablesMissing,operationalClearance:false,status:'HOLD',unverified:['complete_authorized_eight_role_policy','provider_managed_temp','function_definitions','hosted_behavior','persistence']};
}
function readEvidence(file,expected){
 if(!/^[a-f0-9]{64}$/.test(expected||''))throw Error('EXPECTED_SHA_REQUIRED');const bytes=fs.readFileSync(file);
 if(bytes.length>4*1024*1024||createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('EVIDENCE_HASH_OR_SIZE');
 const text=bytes.toString('utf8');return text.trimEnd().split(/\r?\n/).map(x=>JSON.parse(x));
}
module.exports={invoiceContract,invoiceCompatibility,review,readEvidence};
if(require.main===module){try{console.log(JSON.stringify(review(readEvidence(process.argv[2],process.argv[3]))));}catch{console.error('RB08 evidence rejected');process.exitCode=1;}}
