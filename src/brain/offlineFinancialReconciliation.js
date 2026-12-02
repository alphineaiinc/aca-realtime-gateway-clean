"use strict";
// Synthetic invoice comparison and review evidence only. No financial posting.
const {createHash}=require("node:crypto");
const fail=code=>{throw Error(code)};
const hash=x=>createHash("sha256").update(x).digest("hex");
const digest=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==="string"&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
function exact(x,keys){if(!x||Object.getPrototypeOf(x)!==Object.prototype||Reflect.ownKeys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)||!Object.hasOwn(Object.getOwnPropertyDescriptor(x,k),"value")))fail("INVALID_FINANCIAL_SHAPE")}
function installFinancialReconciliation(db,{scope,transaction,load,closure,closedEvaluation,finalization,readVerifiedSyntheticInvoice}){
  db.exec(`CREATE TABLE IF NOT EXISTS offline_invoices(tenant INTEGER NOT NULL,period TEXT NOT NULL,currency TEXT NOT NULL,invoice TEXT NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(tenant,period),UNIQUE(tenant,invoice),FOREIGN KEY(tenant,period) REFERENCES offline_finalizations(tenant,period)) STRICT;
    CREATE TABLE IF NOT EXISTS offline_adjustment_reviews(tenant INTEGER NOT NULL,event TEXT NOT NULL,period TEXT NOT NULL,currency TEXT NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(tenant,event),FOREIGN KEY(tenant,event) REFERENCES offline_adjudications(tenant,event),FOREIGN KEY(tenant,period) REFERENCES offline_invoices(tenant,period)) STRICT;
    CREATE TRIGGER IF NOT EXISTS offline_invoice_scope BEFORE INSERT ON offline_invoices WHEN NOT EXISTS(SELECT 1 FROM offline_finalizations WHERE tenant=NEW.tenant AND period=NEW.period AND currency=NEW.currency) BEGIN SELECT RAISE(ABORT,'INVOICE_SCOPE'); END;
    CREATE TRIGGER IF NOT EXISTS offline_review_scope BEFORE INSERT ON offline_adjustment_reviews WHEN NOT EXISTS(SELECT 1 FROM offline_invoices WHERE tenant=NEW.tenant AND period=NEW.period AND currency=NEW.currency) OR NOT EXISTS(SELECT 1 FROM offline_adjudications WHERE tenant=NEW.tenant AND event=NEW.event AND period=NEW.period AND currency=NEW.currency) BEGIN SELECT RAISE(ABORT,'REVIEW_SCOPE'); END;`);
  for(const [table,key] of [["offline_invoices","tenant=NEW.tenant AND (period=NEW.period OR invoice=NEW.invoice)"],["offline_adjustment_reviews","tenant=NEW.tenant AND event=NEW.event"]]){
    for(const op of ["UPDATE","DELETE"])db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT,'IMMUTABLE_FINANCIAL_EVIDENCE'); END;`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_replace BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${key}) BEGIN SELECT RAISE(ABORT,'IMMUTABLE_FINANCIAL_EVIDENCE'); END;`);
  }
  const args=s=>[s.tenantId,s.period,s.currency];
  function context(s){const t=load(s),c=closure(s),f=finalization.verifyStored(s,t,c);if(!f)fail("FINALIZATION_REQUIRED");return {f,q:closedEvaluation(s,t,c).quote}}
  function invoiceBody(s,{f,q},p){
    exact(p,["tenantId","period","currency","invoiceId","finalizationDigest","receiptDigest","baseMinor","overageMinor","totalMinor","adjustmentMinor"]);
    if(p.tenantId!==s.tenantId||p.period!==s.period||p.currency!==s.currency||!id(p.invoiceId)||p.finalizationDigest!==f.digest||p.receiptDigest!==f.receipt||p.baseMinor!==q.baseMinor||p.overageMinor!==q.overageMinor||p.totalMinor!==q.totalMinor||p.adjustmentMinor!==0)fail("INVOICE_MISMATCH");
    return JSON.stringify({version:1,...s,invoiceId:p.invoiceId,finalizationDigest:f.digest,receiptDigest:f.receipt,baseMinor:q.baseMinor,overageMinor:q.overageMinor,totalMinor:q.totalMinor,adjustmentMinor:0,syntheticOnly:true,financialPosted:false,paymentAuthorized:false});
  }
  const stored=s=>db.prepare("SELECT currency,invoice,digest,body FROM offline_invoices WHERE tenant=? AND period=?").get(s.tenantId,s.period);
  function verifyInvoice(s,ctx,row){
    try{const p=JSON.parse(row.body);const {version,syntheticOnly,financialPosted,paymentAuthorized,...input}=p;
      if(row.currency!==s.currency||row.invoice!==p.invoiceId||row.digest!==hash(row.body)||invoiceBody(s,ctx,input)!==row.body)fail("INVOICE_INTEGRITY");
      return p;
    }catch{fail("INVOICE_INTEGRITY")}
  }
  function reconcileInvoice(input){
    const s=scope(input);if(typeof readVerifiedSyntheticInvoice!=="function")fail("INVOICE_AUTHORITY_REQUIRED");
    return transaction(()=>{
      const ctx=context(s),body=invoiceBody(s,ctx,readVerifiedSyntheticInvoice(s)),d=hash(body),p=JSON.parse(body),old=stored(s);
      if(old){verifyInvoice(s,ctx,old);if(old.body!==body||old.digest!==d)fail("INVOICE_CONFLICT");}
      else{if(db.prepare("SELECT 1 FROM offline_invoices WHERE tenant=? AND invoice=?").get(s.tenantId,p.invoiceId))fail("DUPLICATE_INVOICE_ID");db.prepare("INSERT INTO offline_invoices VALUES(?,?,?,?,?,?)").run(...args(s),p.invoiceId,d,body);}
      return Object.freeze({inserted:!old,invoiceDigest:d,totalMinor:p.totalMinor,adjustmentMinor:0,syntheticOnly:true,financialPosted:false,paymentAuthorized:false});
    });
  }
  function recordAdjustmentReviews(input,invoiceDigest,requests){
    const s=scope(input);if(!digest(invoiceDigest)||!Array.isArray(requests)||!requests.length||requests.length>10000)fail("INVALID_REVIEW_REQUEST");
    return transaction(()=>{
      const ctx=context(s),row=stored(s);if(!row)fail("INVOICE_REQUIRED");verifyInvoice(s,ctx,row);if(row.digest!==invoiceDigest)fail("INVOICE_DIGEST_CONFLICT");
      const seen=new Set();let inserted=0;
      for(const r of requests){
        exact(r,["eventId","adjudicationDigest"]);if(!id(r.eventId)||!digest(r.adjudicationDigest)||seen.has(r.eventId))fail("INVALID_REVIEW_REQUEST");seen.add(r.eventId);
        const a=finalization.verifyAdjudication(s,ctx.f,r.eventId);if(a.digest!==r.adjudicationDigest||a.disposition!=="eligible_for_review")fail("ADJUSTMENT_NOT_ELIGIBLE");
        const body=JSON.stringify({version:1,...s,eventId:r.eventId,adjudicationDigest:a.digest,invoiceDigest,finalizationDigest:ctx.f.digest,syntheticOnly:true,adjustmentPosted:false,paymentAuthorized:false}),d=hash(body);
        const old=db.prepare("SELECT period,currency,digest,body FROM offline_adjustment_reviews WHERE tenant=? AND event=?").get(s.tenantId,r.eventId);
        if(old){if(old.period!==s.period||old.currency!==s.currency||old.digest!==d||old.body!==body)fail("REVIEW_CONFLICT_OR_INTEGRITY");}
        else{db.prepare("INSERT INTO offline_adjustment_reviews VALUES(?,?,?,?,?,?)").run(s.tenantId,r.eventId,s.period,s.currency,d,body);inserted++;}
      }
      return Object.freeze({inserted,reviewCount:seen.size,syntheticOnly:true,adjustmentPosted:false,paymentAuthorized:false});
    });
  }
  return {reconcileInvoice,recordAdjustmentReviews};
}
module.exports={installFinancialReconciliation};
