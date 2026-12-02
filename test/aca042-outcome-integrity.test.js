"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");
const { createCallHistory } = require("../src/voice/callHistory");

test("ACA042 duplicate metering must not inflate call attribution", async t => {
  const db = new PGlite();
  t.after(() => db.close());

  await db.exec(`
    CREATE TABLE master_tenants(id integer PRIMARY KEY);
    INSERT INTO master_tenants VALUES (7),(9);
    CREATE TABLE voice_workflow_definitions(
      workflow_id text, version int,
      PRIMARY KEY(workflow_id,version)
    );
    INSERT INTO voice_workflow_definitions VALUES ('fixture',1);
  `);

  for (const file of [
    "006_create_analytics_events.sql",
    "009_customer_requests.sql",
    "016_billable_usage_keys.sql"
  ]) {
    await db.exec(fs.readFileSync("migrations/" + file, "utf8"));
  }

  const shared = "CA" + "a".repeat(32);
  const unknown = "CA" + "b".repeat(32);

  for (const [tenant, intent] of [
    [7,"tenant_seven"],
    [9,"tenant_nine"]
  ]) {
    await db.query(`
      INSERT INTO aca_customer_requests
      (tenant_id,call_sid,workflow_id,workflow_version,intent,details)
      VALUES ($1,$2,'fixture',1,$3,'{}')
    `,[tenant,shared,intent]);
  }

  for (const [tenant,id] of [
    [7,shared],[7,shared],[7,unknown],[9,shared]
  ]) {
    await db.query(`
      INSERT INTO analytics_events
      (tenant_id,event_type,quantity,unit,meta)
      VALUES ($1,'ACA_VERIFIED_USAGE',12,'voice_seconds',
      jsonb_build_object('event_id',$2::text))
    `,[tenant,id]);
  }

  let body;
  let status = 200;

  const res = {
    set() {},
    status(code) { status = code; return this; },
    json(value) { body = value; return this; }
  };

  await createCallHistory(db.query.bind(db))(
    { verifiedTenantId:7, query:{} },res
  );

  assert.equal(status,200);
  assert.equal(body.coverage,"metered_calls_only");

  console.log("ACA042 observed call rows:",body.calls.length);
  console.log("ACA042 observed statuses:",
    body.calls.map(c => c.requestStatus));

  assert.doesNotMatch(JSON.stringify(body),/tenant_nine/);

  assert.equal(body.calls.length,2,
    "Duplicate metering inflated the distinct call count");

  assert.deepEqual(
    body.calls.map(c => c.requestStatus).sort(),
    ["no_recorded_request","request_recorded"]
  );
});

async function outcomeFixture(t) {
  const db = new PGlite();
  t.after(() => db.close());

  await db.exec(`
    CREATE TABLE master_tenants(id integer PRIMARY KEY);
    INSERT INTO master_tenants VALUES (7),(9);
    CREATE TABLE voice_workflow_definitions(
      workflow_id text, version int,
      PRIMARY KEY(workflow_id,version)
    );
    INSERT INTO voice_workflow_definitions VALUES ('fixture',1);
  `);

  for (const file of [
    "006_create_analytics_events.sql",
    "009_customer_requests.sql",
    "016_billable_usage_keys.sql"
  ]) {
    await db.exec(fs.readFileSync("migrations/" + file,"utf8"));
  }

  async function meter(tenant,id,quantity) {
    await db.query(`
      INSERT INTO analytics_events
      (tenant_id,event_type,quantity,unit,meta)
      VALUES ($1,'ACA_VERIFIED_USAGE',$3,'voice_seconds',
        jsonb_build_object('event_id',$2::text))
    `,[tenant,id,quantity]);
  }

  async function request(tenant,id,intent) {
    await db.query(`
      INSERT INTO aca_customer_requests
      (tenant_id,call_sid,workflow_id,workflow_version,intent,details)
      VALUES ($1,$2,'fixture',1,$3,'{}')
    `,[tenant,id,intent]);
  }

  async function history(tenant) {
    let body;
    let status=200;
    const res={
      set(){},
      status(code){status=code;return this;},
      json(value){body=value;return this;}
    };

    await createCallHistory(db.query.bind(db))(
      {verifiedTenantId:tenant,query:{}},res
    );

    assert.equal(status,200);
    return body.calls;
  }

  return {meter,request,history};
}

test("ACA042 conflicting durations remain unknown",async t=>{
  const f=await outcomeFixture(t);
  const id="CA"+"c".repeat(32);

  await f.meter(7,id,12);
  await f.meter(7,id,35);

  const calls=await f.history(7);

  assert.equal(calls.length,1);
  assert.equal(calls[0].voiceSeconds,null);
  assert.equal(calls[0].requestStatus,"no_recorded_request");
});

test("ACA042 identical identifiers preserve tenant isolation",async t=>{
  const f=await outcomeFixture(t);
  const id="CA"+"d".repeat(32);

  await f.meter(7,id,12);
  await f.meter(9,id,35);
  await f.request(7,id,"tenant_seven");
  await f.request(9,id,"tenant_nine");

  const seven=await f.history(7);
  const nine=await f.history(9);

  assert.equal(seven.length,1);
  assert.equal(nine.length,1);
  assert.equal(Number(seven[0].voiceSeconds),12);
  assert.equal(Number(nine[0].voiceSeconds),35);
  assert.equal(seven[0].intent,"tenant_seven");
  assert.equal(nine[0].intent,"tenant_nine");
});

test("ACA042 recorded request is not a confirmed business outcome",async t=>{
  const f=await outcomeFixture(t);
  const id="CA"+"e".repeat(32);
  const unknown="CA"+"f".repeat(32);

  await f.meter(7,id,15);
  await f.meter(7,unknown,20);
  await f.request(7,id,"booking");

  const calls=await f.history(7);

  assert.deepEqual(
    calls.map(c=>c.requestStatus).sort(),
    ["no_recorded_request","request_recorded"]
  );

  assert.doesNotMatch(
    JSON.stringify(calls),
    /booking_confirmed|conversation_completed/
  );
});

test("ACA042 reporting limit applies to distinct calls",async t=>{
  const f=await outcomeFixture(t);

  for(let i=0;i<105;i++){
    const id="CA"+i.toString(16).padStart(32,"0");
    await f.meter(7,id,i+1);
    await f.meter(7,id,i+1);
  }

  const calls=await f.history(7);

  assert.equal(calls.length,100);
  assert.equal(
    new Set(calls.map(c=>Number(c.voiceSeconds))).size,
    100
  );
});

