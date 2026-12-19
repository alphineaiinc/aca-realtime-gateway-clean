"use strict";
const { Pool } = require("pg");

// Ohio's shared application and its verified incoming calls use different
// databases on the same Neon endpoint. Never redirect the shared pool.
const ohio = process.env.RENDER_SERVICE_ID === "srv-d3rfh8umcj7s73cj28c0";
const endpoint = /^ep-jolly-band-ahoe2j5p(?:-pooler)?\.(?:c-3\.)?us-east-1\.aws\.neon\.tech$/;
function voiceConnection(raw) {
  try {
    const url = new URL(String(raw || "").trim().replace(/^['"]+|['"]+$/g, ""));
    if (!["postgresql:", "postgres:"].includes(url.protocol) ||
        !endpoint.test(url.hostname) || !["", "5432"].includes(url.port) ||
        !["/neondb", "/aca_main"].includes(url.pathname) || url.hash ||
        [...url.searchParams.keys()].some(k => !["sslmode", "channel_binding", "application_name"].includes(k))) {
      throw new Error();
    }
    url.pathname = "/aca_main";
    url.searchParams.set("sslmode", "verify-full");
    return url.href;
  } catch {
    throw new Error("INVALID_INBOUND_VOICE_DATABASE");
  }
}
let pool;
function inboundPool() {
  if (!ohio) return require("./pool");
  if (!pool) {
    pool = new Pool({
      connectionString: voiceConnection(process.env.DATABASE_URL),
      max: 3, idleTimeoutMillis: 30000, connectionTimeoutMillis: 6000
    });
    pool.on("error", () => console.error({ event: "INBOUND_VOICE_POOL_ERROR" }));
  }
  return pool;
}

// Prove the actual runtime can see its routing schema before a paid test.
// Do not select identifiers, mint a stream grant, or switch on any line.
async function checkBinding(retry=true) {
  if (!ohio) return;
  try {
    const result = await inboundPool().query(`
      SELECT current_database() = 'aca_main' AND
        bool_and(has_table_privilege(relation_name, 'SELECT')) AND
        has_table_privilege('public.voice_stream_grants','INSERT') AND
        has_table_privilege('public.voice_stream_grants','UPDATE') AS ready,
        CASE WHEN to_regclass('public.aca_realtime_admission') IS NULL THEN false
             ELSE has_table_privilege(to_regclass('public.aca_realtime_admission'),'SELECT')
              AND has_table_privilege(to_regclass('public.aca_realtime_admission'),'UPDATE')
        END AS line_ready,
        has_table_privilege(to_regclass('public.aca_realtime_businesses'),'SELECT')
          AND has_table_privilege(to_regclass('public.aca_realtime_markets'),'SELECT') AS shared_ready
      FROM unnest(ARRAY[
        'public.tenant_phone_numbers', 'public.master_tenants',
        'public.tenant_workflow_configs', 'public.voice_workflow_definitions',
        'public.aca_voice_owner_confirmations', 'public.businesses',
        'public.voice_stream_grants', 'public.tenant_voice_profile'
      ]) AS required(relation_name)`);
    if (result.rows[0]?.ready !== true) throw new Error();
    console.info({ event: "INBOUND_VOICE_SCHEMA_READY" });
    if (result.rows[0].line_ready) console.info({ event: "REALTIME_ADMISSION_READY" });
    if (result.rows[0].shared_ready) console.info({ event: "SHARED_RECEPTION_READY" });
  } catch {
    // One bounded retry for a suspended database waking up during startup.
    if (retry) {
      console.warn({ event: "INBOUND_VOICE_SCHEMA_RETRY" });
      await new Promise(resolve=>setTimeout(resolve,1000));
      return checkBinding(false);
    }
    console.error({ event: "INBOUND_VOICE_SCHEMA_UNAVAILABLE" });
  }
}
module.exports = { inboundPool, voiceConnection, checkBinding };
