"use strict";
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { EventEmitter } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { Pool } = require("pg");
const { assess } = require("../../src/voice/callerNumberPolicy");
const { createCarrierAdmissionStore } = require("../../src/voice/carrierAdmissionStore");
const { createSipGatewayAdapter } = require("../../src/voice/sipGatewayAdapter");
const { attachAsteriskMedia } = require("../../src/voice/asteriskMediaBridge");
const { measureExpansionReadiness } = require("../../src/analytics/commercialReadiness");
const { buildWorkflowDefinition } = require("../../src/voice/workflowDefinitionCatalog");
const pilot = require("../../src/security/pilotReadiness");

assert.match(process.env.PGHOST || "", /^\//);
assert.equal(process.env.PGDATABASE, "aca_africa_test");
const pool = new Pool({ connectionTimeoutMillis: 3000, statement_timeout: 9000 });
const store = createCarrierAdmissionStore(pool);
const gateway = createSipGatewayAdapter({
  verifySignaling: async input => input.proof === "synthetic-signal" ? input.identity : null,
  verifyMedia: async input => input.proof === "synthetic-media" ? input.identity : null,
  lookupBinding: store.lookupBinding, store,
});
const number = "+2348000000000";
const signal = (callId, extra = {}) => ({ proof: "synthetic-signal",
  identity: { carrier:"sip", accountId:"fixture", calledNumber:number, callId, ...extra } });
const media = (callId, extra) => ({ ...signal(callId, extra), proof:"synthetic-media" });
const month = "2026-11";
const measure = overrides => measureExpansionReadiness(pool, { tenantId:1, country:"NG", month, ...overrides });

before(async () => {
  await pool.query(`CREATE TABLE public.master_tenants (id integer PRIMARY KEY,business_name text,preferred_lang text,region text);
    INSERT INTO public.master_tenants VALUES (1,'Fixture','en-US','NG'),(2,'Other','en-NG','GH');
    CREATE TABLE public.kb_entries (id bigint PRIMARY KEY,tenant_id bigint,query_text text,answer text,embedding text);
    INSERT INTO public.kb_entries VALUES (1,1,'fixture question','fixture answer','fixture');`);
  for (const migration of [
    "006_create_analytics_events.sql", "007_secure_voice_routing.sql", "009_customer_requests.sql", "010_notification_recipients.sql", "011_verified_business_login.sql",
    "019_carrier_admission.sql", "draft_aca_scheduling_recovery.sql", "draft_aca_pilot_readiness.sql", "draft_aca_pilot_dispatch_fence.sql"
  ]) await pool.query(readFileSync("migrations/" + migration,"utf8"));
  await pool.query("INSERT INTO public.aca_carrier_bindings VALUES ('sip','fixture',$1,1,true)",[number]);
  const schema = buildWorkflowDefinition("generic");
  await pool.query("INSERT INTO public.voice_workflow_definitions(workflow_id,version,schema_json,is_active) VALUES ('generic',1,$1,true)",[schema]);
  await pool.query(`INSERT INTO public.tenant_workflow_configs VALUES (1,'generic',1,true);
    INSERT INTO public.aca_notification_recipients(tenant_id,email,verified_at,is_active) VALUES (1,'staff@example.test',now(),true);
    INSERT INTO public.analytics_events(tenant_id,event_type,quantity,unit,created_at) VALUES
      (1,'ACA_VERIFIED_USAGE',60,'voice_seconds','2026-11-02'),
      (1,'untrusted',500,'voice_seconds','2026-11-02'),
      (2,'ACA_VERIFIED_USAGE',200,'voice_seconds','2026-11-02');`);
});
after(() => pool.end());

test("Nigerian numbering scope reaches the native SIP binding and verified media", async () => {
  const canonical = assess("+234 800 000 0000").e164;
  assert.equal(canonical,number);
  assert.equal(await gateway.issue(signal("new",{calledNumber:"+23408000000000"})),null);
  assert.equal(await gateway.issue(signal("new",{calledNumber:"08000000000"})),null);
  assert.equal(await gateway.issue(signal("new",{accountId:"unknown"})),null);
  assert.equal(await gateway.issue(signal("new",{carrier:"twilio"})),null);
  assert.equal(await gateway.issue(media("new")),null);
  const tokens = (await Promise.all([gateway.issue(signal("new")),gateway.issue(signal("new"))])).filter(Boolean);
  assert.equal(tokens.length,1);
  assert.equal(await gateway.consume(signal("new"),tokens[0]),null);
  assert.equal(await gateway.consume(media("new",{accountId:"unknown"}),tokens[0]),null);
  const results = (await Promise.all([gateway.consume(media("new"),tokens[0]),gateway.consume(media("new"),tokens[0])])).filter(Boolean);
  assert.equal(results.length,1);
  assert.equal(results[0].tenantId,1);
  const socket = new EventEmitter();
  let frames=0, closed=0;
  socket.close=()=>{};
  attachAsteriskMedia({socket,admitted:results[0],onAudio:()=>frames++,onClose:()=>closed++});
  socket.emit("message",Buffer.from('{"event":"MEDIA_START","format":"alaw","optimal_frame_size":160}'),false);
  socket.emit("message",Buffer.alloc(160),true);
  assert.deepEqual([frames,closed],[0,1]);
});

test("grant lifetime starts after a native binding lock wait", async t => {
  const blocker=await pool.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT 1 FROM public.aca_carrier_bindings FOR UPDATE");
    const result=gateway.issue(signal("clock")).then(value=>({value}),error=>({error}));
    try {
      let waiting=false;
      for (let i=0;i<100&&!waiting;i++) {
        const {rows}=await pool.query("SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",[blocker.processID]);
        waiting=rows.length===1;
        if (!waiting) await delay(10);
      }
      assert.equal(waiting,true);
      await delay(1200);
      await blocker.query("COMMIT");
      const outcome=await result;
      assert.ok(outcome.value);
      const {rows:[row]}=await pool.query("SELECT extract(epoch FROM expires_at-clock_timestamp())::float8 AS seconds FROM public.aca_carrier_grants WHERE consumed_at IS NULL");
      assert.ok(row.seconds>59, `remaining lease: ${row.seconds}`);
      t.diagnostic(`native binding lock held over 1.2s, remaining lease ${row.seconds.toFixed(3)}s`);
      await pool.query("UPDATE public.aca_carrier_grants SET expires_at=clock_timestamp()-interval '1 second' WHERE consumed_at IS NULL");
      assert.equal(await gateway.consume(media("clock"),outcome.value),null);
    } finally {
      await blocker.query("ROLLBACK");
      await result;
    }
  } finally { blocker.release(); }
});

test("revocation and reassignment invalidate stored Nigerian media authority", async () => {
  const token=await gateway.issue(signal("reassign"));
  assert.ok(token);
  try {
    await pool.query("UPDATE public.aca_carrier_bindings SET active=false");
    assert.equal(await gateway.consume(media("reassign"),token),null);
    await pool.query("UPDATE public.aca_carrier_bindings SET active=true,tenant_id=2");
    assert.equal(await gateway.consume(media("reassign"),token),null);
  } finally { await pool.query("UPDATE public.aca_carrier_bindings SET active=true,tenant_id=1"); }
  assert.equal(await gateway.consume(media("reassign"),token),null);
});

test("expansion report binds stored market, keeps missing inputs unknown and contains no external dispatch", async t => {
  assert.equal(await measure({country:"GH"}),null);
  const proposed=await measure({ evidence:{legalPrivacyApproval:"approved",pilotPerformance:"live"} });
  assert.equal(proposed.evidence.legalPrivacyApproval,"unknown");
  assert.equal(proposed.evidence.pilotPerformance,"unknown");
  assert.equal(proposed.evidence.operatingEconomics,"unknown");
  assert.equal(proposed.totalOperatingCostMicros,null);
  assert.equal(proposed.dispatchAuthority,"not_authorized");
  assert.equal(proposed.operationalAcceptance,"hold");
  const gh=await measure({tenantId:2,country:"GH"});
  assert.equal(gh.evidence.languageCapability,"evaluation_only");
  assert.equal(gh.evidence.providerEligibility,"unknown");
  const invalid=JSON.stringify({1:{[month]:{costs:{voiceSecondMicros:"10"}}}});
  assert.equal((await measure({rawConfig:invalid})).meteredSubtotalMicros,null);
  const config=JSON.stringify({1:{[month]:{costs:{voiceSecondMicros:"10",aiTokenMicros:"2"}}}});
  const measured=await measure({rawConfig:config});
  assert.equal(measured.meteredSubtotalMicros,"600");
  assert.equal(measured.evidence.operatingEconomics,"metered_subtotal_only");
  assert.equal(measured.totalOperatingCostMicros,null);
  assert.deepEqual(await measure({rawConfig:config}),measured);
  t.diagnostic(JSON.stringify(measured));
});

test("persisted pilot verification, drift and revocation remain distinct from release and actual performance", async () => {
  const requirements={businessName:"Fixture",region:"NG",language:"en-US",requirements:"Synthetic owner review",
    workflow:{id:"generic",version:1},requiredFields:{capture_request:["date","time","name","phone"]},
    knowledgeEntryIds:["1"],escalationPolicyRef:"fixture/staff",integration:{operations:[],durableRecovery:false}};
  const proposal=await pilot.propose(pool,1,{expectedRevision:0,requirements},{});
  assert.equal((await measure()).evidence.workflowBehavior,"unknown");
  const verified=await pilot.verify(pool,1,{revision:proposal.revision,requirementsDigest:proposal.requirementsDigest,approvalRef:"fixture/review"},{});
  assert.equal((await measure()).evidence.workflowBehavior,"configuration_verified");
  await pool.query("UPDATE public.kb_entries SET answer='fixture changed'");
  assert.equal((await measure()).evidence.workflowBehavior,"unknown");
  await pool.query("UPDATE public.kb_entries SET answer='fixture answer'");
  await pilot.revoke(pool,1,{revision:proposal.revision,verificationDigest:verified.verificationDigest});
  const revoked=await measure({env:{ACA_PILOT_READINESS_ENABLED:"true"}});
  assert.equal(revoked.pilotConfiguration,"revoked");
  assert.equal(revoked.evidence.workflowBehavior,"unknown");
  assert.equal(revoked.evidence.pilotPerformance,"unknown");
  assert.equal(revoked.dispatchAuthority,"not_authorized");
});
