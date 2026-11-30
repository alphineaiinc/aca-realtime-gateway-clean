"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {Pool}=require("pg");
const {createRetentionFixture}=require("../src/messaging/retentionFixture");
const {createInactiveOutbound}=require("../src/messaging/whatsappInactiveOutbound");
test("terminal reply retention preserves uncertain and held records and durable identity",async t=>{
 const pool=new Pool({connectionString:"postgres://restore_fixture:restore_fixture_only@127.0.0.1:5432/restore_fixture"});t.after(()=>pool.end());
 await pool.query("CREATE TABLE master_tenants(id integer PRIMARY KEY); INSERT INTO master_tenants VALUES(1),(2); CREATE TABLE voice_workflow_definitions(workflow_id text,version integer,PRIMARY KEY(workflow_id,version))");
 for(const p of ["009_customer_requests.sql","draft_aca_whatsapp_inbound.sql","draft_aca_whatsapp_conversation.sql","draft_aca_whatsapp_delivery.sql","draft_aca_whatsapp_staff_handoff.sql","draft_aca_retention_fixture.sql","draft_aca_retention_lifecycle.sql"])await pool.query(fs.readFileSync("migrations/"+p,"utf8"));
 await pool.query("INSERT INTO aca_whatsapp_bindings VALUES('100','200',1,true),('100','201',2,true); INSERT INTO aca_whatsapp_consents VALUES('100','200',1,'14165550101',true,now()),('100','201',2,'14165550101',true,now()); INSERT INTO aca_retention_fixture_policy VALUES(1,true,'clear',60),(2,true,'held',60)");
 const rows=[["old",1,"acknowledged","old"],["fresh",1,"acknowledged","fresh"],["unknown",1,"acknowledged",null],["uncertain",1,"uncertain",null],["escalated",1,"not_delivered","old"],["other",2,"acknowledged","old"]];
 for(const [id,tenant,state,age] of rows){
  await pool.query("INSERT INTO aca_whatsapp_inbound(account_id,message_id,number_id,tenant_id,sender,pending_text,state,workflow_id,workflow_version,workflow_status) VALUES('100',$1,$2,$3,'14165550101','fixture inbound','staff_review','fixture',1,'staff_review')",["wamid."+id,tenant===1?"200":"201",tenant]);
  await pool.query("INSERT INTO aca_whatsapp_replies(account_id,message_id,tenant_id,body) VALUES('100',$1,$2,'fixture reply')",["wamid."+id,tenant]);
  await pool.query("INSERT INTO aca_whatsapp_delivery_fixture(account_id,message_id,tenant_id,reservation_id,state,observation_id,terminal_observed_at) VALUES('100',$1,$2,gen_random_uuid(),$3,$4,CASE WHEN $5::text='old' THEN now()-interval '1 hour' WHEN $5='fresh' THEN now() ELSE NULL END)",["wamid."+id,tenant,state,state==="uncertain"?null:"fixture_"+id,age]);
 }
 await pool.query("INSERT INTO aca_whatsapp_escalations(account_id,message_id,tenant_id) VALUES('100','wamid.escalated',1)");
 const run=createRetentionFixture({pool,syntheticEnabled:true});
 await pool.query("ALTER TABLE aca_retention_fixture_audit ADD CONSTRAINT force_fail CHECK(cleared_replies=0)");
 assert.equal((await run(1)).status,"unavailable");
 assert.equal((await pool.query("SELECT count(*)::int n FROM aca_retention_fixture_tombstones")).rows[0].n,0);
 assert.equal((await pool.query("SELECT body FROM aca_whatsapp_replies WHERE message_id='wamid.old'")).rows[0].body,"fixture reply");
 await pool.query("ALTER TABLE aca_retention_fixture_audit DROP CONSTRAINT force_fail");
 assert.equal((await run(1)).clearedReplies,1);
 assert.equal((await run(2)).status,"denied");
 assert.equal((await run(1)).clearedReplies,0);
 assert.equal((await pool.query("SELECT count(*)::int n FROM aca_whatsapp_replies WHERE body IS NOT NULL")).rows[0].n,5);
 assert.equal((await pool.query("SELECT count(*)::int n FROM aca_whatsapp_delivery_fixture")).rows[0].n,6);
 assert.equal((await pool.query("SELECT count(*)::int n FROM aca_retention_fixture_tombstones")).rows[0].n,1);
 const prepare=createInactiveOutbound({pool,syntheticEnabled:true});
 assert.equal((await prepare({tenantId:1,account:"100",messageId:"wamid.old"})).status,"denied");
 assert.equal((await prepare({tenantId:1,account:"100",messageId:"wamid.fresh"})).status,"prepared_disabled");
});
