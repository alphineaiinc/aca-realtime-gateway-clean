"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const { validateStartup } = require("../src/config/startup");

const fixture = {
  OPENAI_API_KEY: "synthetic-local-only",
  DATABASE_URL: "postgres://fixture@127.0.0.1/test",
  JWT_SECRET: "synthetic-local-signing-material-only",
  NODE_ENV: "test",
  PORT: "0",
};

test("invalid startup values stop the actual entrypoint before database and provider initialization", () => {
  for (const [field, value] of [
    ["OPENAI_API_KEY", " "],
    ["DATABASE_URL", "https://synthetic.example.invalid/no-network"],
    ["KB_DB_URL", "postgres://fixture@127.0.0.1/test?host=untrusted"],
    ["JWT_SECRET", "short-secret-canary"],
    ["PORT", "socket-canary"],
  ]) {
    const child = spawnSync(process.execPath, ["index.js"], {env:{...fixture,[field]:value},encoding:"utf8",timeout:4000});
    assert.equal(child.status,1,child.stderr);
    assert.throws(()=>validateStartup({...fixture,[field]:value}),error=>error.message===field);
    assert.match(child.stderr,/VOICE_ERROR/);
    assert.ok(!child.stderr.includes(value) || value === " ");
    assert.doesNotMatch(child.stdout,/Env validation passed|Database startup|Orchestrator live/);
  }
});

test("hosted configuration rejects synthetic signing material and local fixture port", () => {
  assert.deepEqual(validateStartup(fixture),{port:0});
  assert.throws(()=>validateStartup({...fixture,RENDER:"true"}),/^Error: JWT_SECRET$/);
  assert.throws(()=>validateStartup({...fixture,JWT_SECRET:"x".repeat(40)}),/^Error: JWT_SECRET$/);
  assert.throws(()=>validateStartup({...fixture,RENDER:"true",JWT_SECRET:"local-only-canary-3928-unverified-value"}),/^Error: PORT$/);
});

test("Stripe remains optional until enabled and then requires matching mode and distinct signing material", () => {
  assert.deepEqual(validateStartup(fixture),{port:0});
  const stripe={...fixture,ACA_STRIPE_WEBHOOK_ENABLED:"true",ACA_STRIPE_WEBHOOK_MODE:"test",
    STRIPE_SECRET_KEY:"sk_test_synthetic_only",STRIPE_WEBHOOK_SECRET:"whsec_synthetic_local_only_fixture",
    ACA_STRIPE_PLATFORM_ACCOUNT:"acct_synthetic"};
  assert.deepEqual(validateStartup(stripe),{port:0});
  assert.throws(()=>validateStartup({...stripe,ACA_STRIPE_WEBHOOK_MODE:"live"}),/^Error: STRIPE_SECRET_KEY$/);
  assert.throws(()=>validateStartup({...stripe,JWT_SECRET:stripe.STRIPE_WEBHOOK_SECRET}),/^Error: STRIPE_WEBHOOK_SECRET$/);
  assert.throws(()=>validateStartup({...stripe,ACA_STRIPE_PLATFORM_ACCOUNT:""}),/^Error: ACA_STRIPE_PLATFORM_ACCOUNT$/);
});

test("actual health handler reports liveness with no unvalidated environment values", () => {
  const source=readFileSync("index.js","utf8");
  const handler=source.match(/app\.get\("\/health", \(req, res\) => \{[\s\S]*?\n\}\);/)[0];
  const env={NODE_ENV:"diagnostic-secret-canary",RENDER_SERVICE_ID:"srv-dc2ffvm8bjmc73fhn8j0",RENDER_GIT_COMMIT:"invalid-commit-canary"};
  let response;
  const headers={};
  vm.runInNewContext(handler,{process:{env},app:{get(_path,fn){
    fn({}, {set(name,value){headers[name]=value;},status(code){assert.equal(code,200);return this;},json(value){response=value;}});
  }}});
  assert.equal(response.scope,"liveness");
  assert.equal(response.environment,"production");
  assert.equal(headers["Cache-Control"],"no-store");
  assert.doesNotMatch(JSON.stringify(response),/canary|ready/);
});
