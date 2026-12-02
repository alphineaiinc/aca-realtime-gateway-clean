"use strict";

const { connectionPolicy } = require("../db/connectionPolicy");

function validateStartup(env) {
  const invalid = name => { throw Error(name); };
  if (env.RENDER !== undefined && !["true", "false"].includes(env.RENDER)) invalid("RENDER");
  if (env.RENDER === "false" && env.RENDER_SERVICE_ID) invalid("RENDER");
  const hosted = env.RENDER === "true" || Boolean(env.RENDER_SERVICE_ID);
  // Optional deployment pin: compares supplied metadata, not an attestation of code bytes.
  const revision = /^[0-9a-f]{40}$/;
  if (hosted && env.RENDER_GIT_COMMIT !== undefined &&
      (typeof env.RENDER_GIT_COMMIT !== "string" || !revision.test(env.RENDER_GIT_COMMIT))) invalid("RENDER_GIT_COMMIT");
  if (env.ACA_EXPECTED_RUNTIME_COMMIT !== undefined) {
    if (typeof env.ACA_EXPECTED_RUNTIME_COMMIT !== "string" || !revision.test(env.ACA_EXPECTED_RUNTIME_COMMIT)) invalid("ACA_EXPECTED_RUNTIME_COMMIT");
    if (!hosted || env.RENDER_GIT_COMMIT !== env.ACA_EXPECTED_RUNTIME_COMMIT) invalid("RENDER_GIT_COMMIT");
  }
  if (env.ACA_STRIPE_WEBHOOK_ENABLED !== undefined && !["true", "false"].includes(env.ACA_STRIPE_WEBHOOK_ENABLED)) invalid("ACA_STRIPE_WEBHOOK_ENABLED");
  const required = name => {
    const value = env[name];
    if (typeof value !== "string" || !value.trim() || value !== value.trim() || /[\r\n]/.test(value)) invalid(name);
    return value;
  };
  const signingSecret = (name, minimum) => {
    const value = required(name);
    if (Buffer.byteLength(value) < minimum || /^(.)\1+$/.test(value) ||
        /^(?:change[-_ ]?me|replace[-_ ]?me|your[-_ ]|placeholder)/i.test(value) ||
        (hosted && /(?:^|[_-])(?:synthetic|fixture)(?:[_-]|$)/i.test(value))) invalid(name);
    return value;
  };
  const database = name => {
    try {
      const policy = connectionPolicy(required(name));
      if (hosted && policy.ssl === false) invalid(name);
    } catch { invalid(name); }
  };

  required("OPENAI_API_KEY");
  database("DATABASE_URL");
  if (env.KB_DB_URL) database("KB_DB_URL");
  if (env.KB_DATABASE_URL) database("KB_DATABASE_URL");
  // Require exact agreement rather than silently selecting one conflicting credential.
  if (env.KB_DB_URL && env.KB_DATABASE_URL && env.KB_DB_URL !== env.KB_DATABASE_URL) invalid("KB_DATABASE_URL");
  const jwt = signingSecret("JWT_SECRET", 32);
  if (env.ACA_STRIPE_WEBHOOK_ENABLED === "true") {
    const apiKey = required("STRIPE_SECRET_KEY");
    if (apiKey === jwt) invalid("STRIPE_SECRET_KEY");
    const mode = env.ACA_STRIPE_WEBHOOK_MODE;
    if (!["test", "live"].includes(mode)) invalid("ACA_STRIPE_WEBHOOK_MODE");
    if (!new RegExp(`^(?:sk|rk)_${mode}_[A-Za-z0-9][A-Za-z0-9_]*$`).test(apiKey)) invalid("STRIPE_SECRET_KEY");
    const webhook = signingSecret("STRIPE_WEBHOOK_SECRET", 32);
    if (!/^whsec_[A-Za-z0-9][A-Za-z0-9_]*$/.test(webhook) || webhook === jwt) invalid("STRIPE_WEBHOOK_SECRET");
    if (!/^acct_[A-Za-z0-9]+$/.test(env.ACA_STRIPE_PLATFORM_ACCOUNT || "")) invalid("ACA_STRIPE_PLATFORM_ACCOUNT");
  }
  const port = env.PORT ?? "8080";
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || (hosted && Number(port) === 0)) invalid("PORT");
  return { port: Number(port) };
}

module.exports = { validateStartup };
