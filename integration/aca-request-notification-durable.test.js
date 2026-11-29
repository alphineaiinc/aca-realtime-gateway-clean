"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {Pool}=require("pg");
const {deliverOne}=require("../src/voice/requestNotificationWorker");
test("existing durable notification worker: concurrent claim, tenant binding, uncertain restart and atomic acknowledgement",async t=>{
 const pool=new Pool({connectionString:"postgres://notification_fixture:notification_fixture_only@127.0.0.1:5432/notification_fixture"});
 t.after(()=>pool.end());
 await pool.query("CREATE TABLE public.master_tenants(id integer PRIMARY KEY); INSERT INTO public.master_tenants VALUES(1),(2); CREATE TABLE public.voice_workflow_definitions(workflow_id text,version integer,PRIMARY KEY(workflow_id,version)); INSERT INTO public.voice_workflow_definitions VALUES('fixture',1)");
 for(const p of ["009_customer_requests.sql","010_notification_recipients.sql","018_request_email_reservations.sql","draft_aca_request_notification_state.sql"])await pool.query(fs.readFileSync("migrations/"+p,"utf8"));
 await pool.query("INSERT INTO aca_notification_recipients VALUES(1,'one@example.invalid',now(),true),(2,'two@example.invalid',now(),true); INSERT INTO aca_customer_requests(tenant_id,call_sid,workflow_id,workflow_version,intent,details) VALUES(1,'fixture1','fixture',1,'capture','{}'),(2,'fixture2','fixture',1,'capture','{}'); INSERT INTO aca_request_outbox(request_id,tenant_id) SELECT id,tenant_id FROM aca_customer_requests");
 await assert.rejects(pool.query("INSERT INTO aca_request_email_reservations(request_id,tenant_id,recipient,message_id) VALUES(1,2,'two@example.invalid','wrong')"),e=>e.code==="23503");
 let calls=0;
 const sendMail=async mail=>{calls++;assert.equal(mail.to,"one@example.invalid");return {accepted:[mail.to]}};
 assert.equal(await deliverOne({pool,sendMail}),false);
 const env={ACA_PRODUCTION_EMAIL_ENABLED:"true",RENDER_SERVICE_ID:"srv-d3rfh8umcj7s73cj28c0",ACA_PRODUCTION_EMAIL_DATABASE:"notification_fixture"};
 for(const [key,value] of Object.entries(env)){const previous=process.env[key];process.env[key]=value;t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous})}
 const results=await Promise.all([deliverOne({pool,sendMail}),deliverOne({pool,sendMail})]);assert.equal(results.filter(Boolean).length,1);assert.equal(calls,1);
 await assert.rejects(deliverOne({pool,sendMail:async mail=>{calls++;assert.equal(mail.to,"two@example.invalid");throw Error("synthetic ambiguous timeout")}}),/UNCERTAIN/);
 assert.equal(await deliverOne({pool,sendMail:async()=>{throw Error("must not retry")}}),false);
 let rows=(await pool.query("SELECT r.state,o.delivered_at FROM aca_request_email_reservations r JOIN aca_request_outbox o USING(request_id,tenant_id) ORDER BY r.request_id")).rows;
 assert.equal(rows[0].state,"sent");assert.ok(rows[0].delivered_at);assert.equal(rows[1].state,"uncertain");assert.equal(rows[1].delivered_at,null);
 await pool.query("INSERT INTO aca_customer_requests(tenant_id,call_sid,workflow_id,workflow_version,intent,details) VALUES(1,'fixture3','fixture',1,'capture','{}'); INSERT INTO aca_request_outbox(request_id,tenant_id) SELECT id,tenant_id FROM aca_customer_requests WHERE call_sid='fixture3'");
 await assert.rejects(deliverOne({pool,sendMail:async mail=>{await pool.query("UPDATE aca_request_email_reservations SET state='uncertain' WHERE request_id=3");return {accepted:[mail.to]}}}),/ACK_FAILED/);
 assert.equal((await pool.query("SELECT delivered_at FROM aca_request_outbox WHERE request_id=3")).rows[0].delivered_at,null);
 assert.equal(await deliverOne({pool,sendMail:async()=>{throw Error("must not retry")}}),false);
 await pool.query("INSERT INTO aca_customer_requests(tenant_id,call_sid,workflow_id,workflow_version,intent,details) VALUES(1,'fixture4','fixture',1,'capture','{}'); INSERT INTO aca_request_outbox(request_id,tenant_id) SELECT id,tenant_id FROM aca_customer_requests WHERE call_sid='fixture4'; INSERT INTO aca_request_email_reservations(request_id,tenant_id,recipient,message_id) VALUES(4,1,'one@example.invalid','abandoned')");
 assert.equal(await deliverOne({pool,sendMail:async()=>{throw Error("must not replay abandoned reservation")}}),false);
});
