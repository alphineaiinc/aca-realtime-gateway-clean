"use strict";
const { validateWorkflowSchema } = require("./clusterSchemaLoader");
const { VERSION, sharedSchema, spokenName, receptionFor } = require("./businessReception");
const validated = new WeakSet();
function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}
function normalizePhoneNumber(value) {
  // No country inference: routing keys must already be canonical E.164.
  return typeof value === "string" && /^\+[1-9]\d{1,14}$/.test(value) ? value : null;
}
const failure = (reason) => ({ ok: false, reason });
function isValidatedRoutingContext(context) {
  return !!context && validated.has(context);
}
function createTenantResolver({ query }) {
  return async function resolveTenantFromVoiceContext(input = {}) {
    if (["tenantId", "tenant_id", "businessId", "business_id", "customParameters"].some((k) => input[k] !== undefined)) {
      return failure("UNTRUSTED_IDENTIFIER");
    }
    const calledNumber = normalizePhoneNumber(input.calledNumber);
    if (!calledNumber) return failure("INVALID_CALLED_NUMBER");
    try {
      const phones = await query(`SELECT p.tenant_id, p.is_active, t.preferred_lang, t.region
        FROM public.tenant_phone_numbers p
        JOIN public.master_tenants t ON t.id = p.tenant_id
        WHERE p.phone_number = $1 LIMIT 2`, [calledNumber]);
      if (phones.rows.length !== 1) return failure(phones.rows.length ? "AMBIGUOUS_NUMBER" : "UNKNOWN_NUMBER");
      const tenant = phones.rows[0];
      if (tenant.is_active !== true) return failure("INACTIVE_NUMBER");
      if (!Number.isInteger(tenant.tenant_id) || tenant.tenant_id <= 0) return failure("INVALID_TENANT");
      const mappings = await query(`SELECT c.workflow_id, c.workflow_version, c.is_active,
          d.is_active AS definition_active, d.schema_json
        FROM public.tenant_workflow_configs c
        JOIN public.voice_workflow_definitions d ON d.workflow_id = c.workflow_id AND d.version = c.workflow_version
        WHERE c.tenant_id = $1 LIMIT 2`, [tenant.tenant_id]);
      if (mappings.rows.length !== 1) return failure(mappings.rows.length ? "AMBIGUOUS_WORKFLOW" : "MISSING_WORKFLOW");
      const mapping = mappings.rows[0];
      if (mapping.is_active !== true || mapping.definition_active !== true) return failure("INACTIVE_WORKFLOW");
      let schema;
      try {
        schema = validateWorkflowSchema(mapping.schema_json);
        if (schema.cluster_id !== mapping.workflow_id || schema.version !== mapping.workflow_version) throw new Error();
      } catch { return failure("INVALID_WORKFLOW_SCHEMA"); }
      // Keep the legacy demo, supervised pilot and new customer definitions disjoint.
      const shared=mapping.workflow_id==="request_only" && mapping.workflow_version===VERSION;
      if (shared && !sharedSchema(schema)) return failure("INVALID_WORKFLOW_SCHEMA");
      let reception=null;
      // Require a separately confirmed, explicitly bound name.
      // Never use a caller-supplied identity, a tenant default or a shared label.
      let requestBusiness = null;
      let admissionNumber = calledNumber;
      if (mapping.workflow_id === "request_only") {
        const line = schema.realtime_line;
        // Only an explicitly confirmed secondary information line can use the
        // primary owner's receipt. Keep the signed destination on the grant.
        if (mapping.workflow_version === 2 && line && line.number !== calledNumber) {
          if (line?.kind !== "alphine_public_info" || line.tenant_id !== tenant.tenant_id ||
              ![undefined,"industry_preview_v1"].includes(line.demo) ||
              ![undefined,"Bella"].includes(line.assistant_name) ||
              !normalizePhoneNumber(line.number)) return failure("ROUTING_UNAVAILABLE");
          const additional = await query(`SELECT 1 FROM public.aca_voice_additional_lines x
            JOIN public.aca_voice_owner_confirmations o ON o.phone_number=x.primary_number
              AND o.tenant_id=x.tenant_id AND o.evidence_sha256=x.primary_evidence
            WHERE x.phone_number=$1 AND x.tenant_id=$2 AND x.primary_number=$3
              AND x.enabled AND x.confirmed_at<=CURRENT_TIMESTAMP
              AND NOT EXISTS (SELECT FROM public.aca_voice_owner_confirmations WHERE phone_number=$1)
            LIMIT 2`, [calledNumber,tenant.tenant_id,line.number]);
          if (additional.rows.length !== 1) return failure("UNVERIFIED_REQUEST_BUSINESS");
          admissionNumber = line.number;
          // The additional line has no demo menu, preview codes or assistant nickname.
          schema = {...schema, realtime_line:{kind:line.kind, tenant_id:line.tenant_id, number:calledNumber}};
        }
        const proof = await query(`SELECT o.business_name FROM public.aca_voice_owner_confirmations o
          JOIN public.master_tenants t ON t.id=o.tenant_id AND lower(trim(t.email))=o.owner_email
          JOIN public.businesses b ON b.id=o.tenant_id AND b.name=o.business_name
          JOIN public.tenant_phone_numbers p ON p.tenant_id=o.tenant_id AND p.phone_number=o.phone_number
          WHERE o.phone_number=$1 AND o.tenant_id=$2 AND p.is_active AND o.confirmed_at<=CURRENT_TIMESTAMP
          LIMIT 2`, [admissionNumber, tenant.tenant_id]);
        if (proof.rows.length !== 1 || (!shared && !/^en(?:-|$)/i.test(tenant.preferred_lang || "")) ||
            typeof proof.rows[0].business_name !== "string" ||
            !(shared ? spokenName : /^[A-Za-z0-9][A-Za-z0-9 &'’-]{0,38}$/).test(proof.rows[0].business_name)) {
          return failure("UNVERIFIED_REQUEST_BUSINESS");
        }
        requestBusiness = proof.rows[0].business_name;
        if(shared) {
          reception=await receptionFor(query,tenant,calledNumber);
          if(!reception) return failure("UNAVAILABLE_BUSINESS_RECEPTION");
        }
      }
      let realtimeVoice=null;
      if (schema.realtime_line || schema.realtime_pilot) {
        // Use the verified inbound tenant and locale only. Do not copy
        // profiles by numeric ID between the shared and inbound databases.
        const profiles=await query(`SELECT voice_id,tts_provider FROM public.tenant_voice_profile
          WHERE tenant_id=$1 AND language_code=$2 LIMIT 2`,[tenant.tenant_id,tenant.preferred_lang]);
        if (profiles.rows.length>1) return failure("AMBIGUOUS_VOICE");
        const profile=profiles.rows[0];
        if(shared && profile && profile.tts_provider!=="openai") return failure("INCOMPATIBLE_VOICE_PROFILE");
        if (profile?.tts_provider==="openai" && typeof profile.voice_id==="string") {
          realtimeVoice=profile.voice_id.trim().toLowerCase() || null;
        }
      }
      const context = deepFreeze({ ok: true, requestBusiness, realtimeVoice, reception, tenantId: tenant.tenant_id, businessId: null,
        clusterId: mapping.workflow_id, workflowVersion: mapping.workflow_version,
        calledNumber, admissionNumber, callSid: input.callSid, accountSid: input.accountSid,
        languageCode: tenant.preferred_lang || "en-US", region: tenant.region || null,
        schema: JSON.parse(JSON.stringify(schema)) });
      validated.add(context);
      return context;
    } catch { return failure("ROUTING_UNAVAILABLE"); }
  };
}
async function resolveTenantFromVoiceContext(input) {
  // Lazy import keeps pure validation/tests free of database startup side effects.
  return createTenantResolver({ query: (...args) => require("../db/pool").query(...args) })(input);
}
module.exports = { normalizePhoneNumber, createTenantResolver, resolveTenantFromVoiceContext, isValidatedRoutingContext };
