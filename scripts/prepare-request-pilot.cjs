'use strict';
// Internal operator library, never an HTTP handler. Run after account lockdown
// and approval, using an exclusive transaction client. No login is issued.
const {VERSION,kind,localePattern,spokenName,profileFor}=require('../src/voice/businessReception');
const {voiceFor}=require('../src/voice/realtimeLine');
const definition = {
  cluster_id:'request_only', version:1,
  slot_definitions:{request:{type:'string'}},
  intents:[{intent:'request',required_slots:['request'],optional_slots:[],confirmation_slots:['request']}],
  intake_profile:{required:['request'],optional:[],slotQuestions:{request:'What would you like to request?'}}
};

// The normal verified registration path always selects the common engine.
// The supervised test is only reachable through its dedicated export.
function prepareCustomer(client, options) { return prepare(client,options,false); }
function prepareSupervisedPilot(client, options) { return prepare(client,options,true); }
async function prepare(client, {phone, receipt, locale, region, profile, voice, monthlyLimit}, pilot) {
  const version=pilot ? 1 : VERSION;
  const facts=profileFor(profile);
  if (typeof phone!=='string' || typeof receipt!=='string' || typeof locale!=='string' ||
      typeof region!=='string' || (pilot && (profile || voice || monthlyLimit!==undefined)) ||
      (monthlyLimit!==undefined && (!Number.isInteger(monthlyLimit) || monthlyLimit<1 || monthlyLimit>100)) ||
      (voice!==undefined && (typeof voice!=='string' || !voice || voiceFor({realtimeVoice:voice})!==voice))) {
    throw Error('Invalid registration parameters');
  }
  if (!/^\+[1-9][0-9]{1,14}$/.test(phone) || !/^[0-9a-f]{64}$/.test(receipt) ||
      !(pilot ? /^en-[A-Z]{2}$/ : localePattern).test(locale) || !/^[A-Z]{2}$/.test(region)) throw Error('Invalid registration parameters');
  const one = async (sql, params) => {
    const {rows} = await client.query(sql,params);
    if (rows.length !== 1) throw Error('Registration binding unavailable');
    return rows[0];
  };
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  try {
    await client.query("SET LOCAL lock_timeout='2s'");
    await client.query("SET LOCAL statement_timeout='5s'");
    const owner = await one(`SELECT o.business_name,o.owner_email FROM public.aca_voice_owner_confirmations o
      WHERE o.phone_number=$1 AND o.evidence_sha256=$2 AND o.tenant_id IS NULL
      AND o.confirmed_at<=CURRENT_TIMESTAMP
      AND NOT EXISTS (SELECT FROM public.tenant_phone_numbers p WHERE p.phone_number=o.phone_number)
      AND NOT EXISTS (SELECT FROM public.master_tenants t WHERE lower(trim(t.email))=o.owner_email)
      AND NOT EXISTS (SELECT FROM public.businesses b WHERE lower(trim(b.name))=lower(o.business_name)
        OR lower(trim(b.email))=o.owner_email) FOR UPDATE OF o`,[phone,receipt]);
    if (!(pilot ? /^[A-Za-z0-9][A-Za-z0-9 &'’-]{0,38}$/ : spokenName).test(owner.business_name)) throw Error('Invalid spoken name');
    // Both sequences must independently allocate the same fresh id. Never
    // overwrite, reseed, or adopt an existing business when they disagree.
    const tenant = await one(`INSERT INTO public.master_tenants(email,preferred_lang,region,api_key,jwt_secret)
      VALUES($1,$2,$3,NULL,NULL) RETURNING id`,[owner.owner_email,locale,region]);
    const business = await one(`INSERT INTO public.businesses(name,email) VALUES($1,$2) RETURNING id`,
      [owner.business_name,owner.owner_email]);
    if (!Number.isSafeInteger(tenant.id) || tenant.id<=0 || tenant.id!==business.id) throw Error('Independent identity sequences differ');
    const spec = JSON.stringify(pilot ? definition : {...definition,version,realtime_line:{kind}});
    if (pilot) await client.query(`INSERT INTO public.voice_workflow_definitions(workflow_id,version,schema_json,is_active)
      VALUES('request_only',$2,$1,false) ON CONFLICT DO NOTHING`,[spec,version]);
    await one(`SELECT version FROM public.voice_workflow_definitions WHERE workflow_id='request_only'
      AND version=$2 AND schema_json=$1::jsonb FOR SHARE`,[spec,version]);
    await one(`UPDATE public.aca_voice_owner_confirmations SET tenant_id=$1 WHERE phone_number=$2
      AND tenant_id IS NULL AND evidence_sha256=$3 RETURNING tenant_id`,[tenant.id,phone,receipt]);
    await client.query(`INSERT INTO public.tenant_workflow_configs(tenant_id,workflow_id,workflow_version,is_active)
      VALUES($1,'request_only',$2,false)`,[tenant.id,version]);
    await client.query(`INSERT INTO public.tenant_phone_numbers(phone_number,tenant_id,is_active)
      VALUES($1,$2,false)`,[phone,tenant.id]);
    if (!pilot) {
      await client.query(`INSERT INTO public.aca_realtime_businesses
        (tenant_id,phone_number,language_code,region,public_profile) VALUES ($1,$2,$3,$4,$5)`,
        [tenant.id,phone,locale,region,JSON.stringify(facts)]);
      if (voice) await client.query(`INSERT INTO public.tenant_voice_profile
        (tenant_id,language_code,tts_provider,voice_id) VALUES ($1,$2,'openai',$3)`,[tenant.id,locale,voice]);
      // No quota is inherited from another business. All policies start disabled.
      if (monthlyLimit!==undefined) await client.query(`INSERT INTO public.aca_realtime_admission
        (tenant_id,phone_number,monthly_limit,enabled) VALUES ($1,$2,$3,false)`,[tenant.id,phone,monthlyLimit]);
    }
    await client.query('COMMIT');
    return {tenantId:tenant.id,active:false,workflowVersion:version};
  } catch (error) {
    await client.query('ROLLBACK');
    throw Error('Registration rolled back');
  }
}
module.exports = {prepareCustomer,prepareRequestPilot:prepareCustomer,prepareSupervisedPilot};
