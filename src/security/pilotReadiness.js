"use strict";

const { createHash } = require("node:crypto");
const { buildWorkflowDefinition } = require("../voice/workflowDefinitionCatalog");
const { validateWorkflowSchema } = require("../voice/clusterSchemaLoader");
const { describeSchedulingEndpoint, schedulingRequirements } = require("../voice/schedulingProvider");

const plain = value => value && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const text = (value, max) => typeof value === "string" && value.trim().length > 0 && value === value.trim() && value.length <= max;
const name = /^[a-z][a-z0-9_]{0,63}$/;
const reference = /^[A-Za-z0-9][A-Za-z0-9/_-]{0,119}$/;
const knowledgeId = /^[1-9][0-9]{0,18}$/;
function problem(code) { throw Object.assign(new Error(code), { readinessCode: code }); }

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!plain(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}
const digest = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");

function list(value, pattern, max) {
  return Array.isArray(value) && value.length <= max && new Set(value).size === value.length &&
    value.every(entry => typeof entry === "string" && pattern.test(entry));
}
function sameEntries(left, right) {
  return left.length === right.length && left.every(value => right.includes(value));
}

function validateRequirements(value) {
  if (!exact(value, ["businessName", "region", "language", "requirements", "workflow", "requiredFields",
    "knowledgeEntryIds", "escalationPolicyRef", "integration"]) ||
    !text(value.businessName, 255) || !text(value.region, 64) || !text(value.language, 35) ||
    !text(value.requirements, 2000) || !exact(value.workflow, ["id", "version"]) ||
    typeof value.workflow.id !== "string" || !name.test(value.workflow.id) ||
    !Number.isSafeInteger(value.workflow.version) || value.workflow.version < 1 || value.workflow.version > 2147483647 ||
    !plain(value.requiredFields) || Object.keys(value.requiredFields).length > 32 ||
    !Object.entries(value.requiredFields).every(([intent, fields]) => name.test(intent) && list(fields, name, 32)) ||
    !list(value.knowledgeEntryIds, knowledgeId, 30) || !value.knowledgeEntryIds.length ||
    typeof value.escalationPolicyRef !== "string" || !reference.test(value.escalationPolicyRef) ||
    !exact(value.integration, ["operations", "durableRecovery"]) ||
    !list(value.integration.operations, name, 8) || typeof value.integration.durableRecovery !== "boolean") {
    problem("invalid_requirements");
  }
  try { if (Intl.getCanonicalLocales(value.language)[0] !== value.language) problem("invalid_requirements"); }
  catch { problem("invalid_requirements"); }
  return value;
}

async function checkConfiguration(query, tenantId, value, env, verifying, fence = false) {
  const profile = (await query("SELECT business_name,preferred_lang,region FROM public.master_tenants WHERE id=$1", [tenantId])).rows[0];
  if (!profile) problem("requirements_not_found");
  const { id, version } = value.workflow;
  const mapping = (await query(`SELECT d.schema_json FROM public.tenant_workflow_configs c
    JOIN public.voice_workflow_definitions d ON d.workflow_id=c.workflow_id AND d.version=c.workflow_version
    WHERE c.tenant_id=$1 AND c.workflow_id=$2 AND c.workflow_version=$3${fence ? " FOR SHARE OF c,d" : ""}`, [tenantId, id, version])).rows[0];
  let schema;
  try {
    if (!mapping && verifying) problem("workflow_not_prepared");
    schema = validateWorkflowSchema(mapping ? mapping.schema_json : buildWorkflowDefinition(id));
  } catch (error) {
    if (error.readinessCode) throw error;
    problem("invalid_workflow");
  }
  if (schema.cluster_id !== id || schema.version !== version ||
      !sameEntries(Object.keys(value.requiredFields), schema.intents.map(intent => intent.intent)) ||
      schema.intents.some(intent => !sameEntries(value.requiredFields[intent.intent], intent.required_slots))) {
    problem("invalid_workflow");
  }

  const scheduling = schedulingRequirements(schema);
  if (!sameEntries(value.integration.operations, scheduling.operations) ||
      value.integration.durableRecovery !== scheduling.durableRecovery) problem("invalid_integration");

  const knowledge = (await query(`SELECT id::text AS id,
    encode(sha256(convert_to(query_text,'UTF8')),'hex') AS query_digest,
    encode(sha256(convert_to(answer,'UTF8')),'hex') AS answer_digest
    FROM public.kb_entries WHERE tenant_id=$1 AND id::text=ANY($2::text[]) AND embedding IS NOT NULL
      AND length(trim(query_text)) BETWEEN 1 AND 100000 AND length(trim(answer)) BETWEEN 1 AND 100000
    ORDER BY id${fence ? " FOR SHARE" : ""}`, [tenantId, value.knowledgeEntryIds])).rows;
  if (knowledge.length !== value.knowledgeEntryIds.length) problem("knowledge_unavailable");
  if (!verifying) return null;

  const voice = require("../voice/voiceLocale").classifyVoiceLocale(value.language);
  if (!voice.recognition || !voice.synthesis) problem("voice_locale_unverified");
  if (profile.business_name !== value.businessName || profile.preferred_lang !== value.language ||
      profile.region !== value.region) problem("business_profile_mismatch");
  const recipient = (await query(`SELECT email FROM public.aca_notification_recipients
    WHERE tenant_id=$1 AND is_active AND verified_at IS NOT NULL
      AND email ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\\.[^[:space:]@,;<>]+$'${fence ? " FOR SHARE" : ""}`, [tenantId])).rows[0];
  if (!recipient) problem("escalation_not_prepared");
  const providerBinding = scheduling.operations.length ? describeSchedulingEndpoint(tenantId, {
    ACA_SCHEDULING_PROVIDER_ENDPOINTS: env.ACA_PILOT_PROPOSED_SCHEDULING_ENDPOINTS,
  }) : null;
  if (scheduling.operations.length && !providerBinding) problem("provider_mapping_not_prepared");
  if (scheduling.durableRecovery && !await require("../voice/schedulingRecovery").hasRecoveryStorage(query)) {
    problem("recovery_not_prepared");
  }
  return { verificationDigest: digest({ requirements: value, schema, knowledge, recipient, providerBinding }),
    providerBinding, scheduling, schemaDigest: digest(schema) };
}

async function latest(query, tenantId) {
  const { rows } = await query(`SELECT r.revision,r.requirements,r.requirements_digest,v.verification_digest,v.approval_ref
    FROM public.aca_pilot_revisions r LEFT JOIN public.aca_pilot_verifications v USING (tenant_id,revision)
    WHERE r.tenant_id=$1 ORDER BY r.revision DESC LIMIT 1`, [tenantId]);
  const row = rows[0];
  if (row && digest(row.requirements) !== row.requirements_digest) problem("revision_integrity_failure");
  return row;
}

async function pilotPersistence(query) {
  const { rows } = await query(`SELECT to_regclass('public.aca_pilot_revisions') IS NOT NULL AS has_revisions,
    to_regclass('public.aca_pilot_managed_tenants') IS NOT NULL AS has_enrollments`);
  const state = rows[0];
  if (!state || typeof state.has_revisions !== "boolean" || typeof state.has_enrollments !== "boolean" ||
      (state.has_enrollments && !state.has_revisions)) problem("pilot_storage_unavailable");
  return state;
}

async function isRevoked(query, tenantId, revision) {
  const { rows } = await query("SELECT 1 FROM public.aca_pilot_dispatch_revocations WHERE tenant_id=$1 AND revision=$2",
    [tenantId, revision]);
  return rows.length > 0;
}

function releaseApproval(env, tenantId, row) {
  const approval = JSON.parse(env.ACA_PILOT_CONNECTION_AUTHORIZATIONS || "{}")?.[tenantId];
  return exact(approval, ["revision", "verificationDigest", "authorizationRef"]) &&
    typeof approval.authorizationRef === "string" && reference.test(approval.authorizationRef) &&
    !!row?.verification_digest && row.revision === approval.revision && row.verification_digest === approval.verificationDigest;
}

async function status(query, tenantId, env) {
  const storage = await pilotPersistence(query);
  if (!storage.has_revisions) problem("pilot_storage_unavailable");
  const row = await latest(query, tenantId);
  if (!row) return { status: "missing", revision: 0, dispatchAuthority: "not_authorized", operationalAcceptance: "hold" };
  let verified = false;
  let configured = false;
  const revoked = !!row.verification_digest && await isRevoked(query, tenantId, row.revision);
  if (row.verification_digest) {
    try {
      const check = await checkConfiguration(query, tenantId, row.requirements, env, true);
      verified = check.verificationDigest === row.verification_digest;
      configured = env.ACA_PILOT_READINESS_ENABLED === "true" && storage.has_enrollments && verified && !!check.providerBinding &&
        describeSchedulingEndpoint(tenantId, env) === check.providerBinding &&
        (!check.scheduling.durableRecovery || env.ACA_SCHEDULING_RECOVERY_ENABLED === "true") && releaseApproval(env, tenantId, row);
    } catch (error) { if (!error.readinessCode) throw error; }
  }
  return {
    status: revoked ? "revoked" : verified ? "verified" : "proposed",
    configurationStatus: verified ? "verified" : "proposed", revision: row.revision,
    dispatchAuthority: revoked ? "revoked" : configured ? "authorized" : "not_authorized",
    requirements: row.requirements, requirementsDigest: row.requirements_digest,
    ...(verified && !revoked ? { verificationDigest: row.verification_digest, approvalRef: row.approval_ref } : {}),
    verificationStale: !!row.verification_digest && !verified, operationalAcceptance: "hold",
  };
}

async function lockTenant(query, tenantId) {
  const locked = await query("SELECT id FROM public.master_tenants WHERE id=$1 FOR UPDATE", [tenantId]);
  if (locked.rows.length !== 1) problem("requirements_not_found");
}

async function withTenant(pool, tenantId, work) {
  const client = await pool.connect();
  const query = (text, values) => client.query(text, values);
  const cancellation = new AbortController();
  const disconnected = () => cancellation.abort();
  client.once?.("error", disconnected);
  let releasedNormally = false;
  try {
    await query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await query("SET LOCAL lock_timeout = '3s'");
    await query("SET LOCAL statement_timeout = '4s'");
    await lockTenant(query, tenantId);
    const result = await work(query, cancellation.signal);
    cancellation.signal.throwIfAborted();
    await query("COMMIT");
    releasedNormally = true;
    return result;
  } catch (error) {
    try { await query("ROLLBACK"); releasedNormally = true; } catch {}
    throw error;
  } finally {
    client.removeListener?.("error", disconnected);
    client.release(!releasedNormally);
  }
}

async function propose(pool, tenantId, input, env) {
  if (!exact(input, ["expectedRevision", "requirements"]) || !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 0 || input.expectedRevision >= 2147483647) problem("invalid_revision");
  const requirements = validateRequirements(input.requirements);
  return withTenant(pool, tenantId, async query => {
    const previous = await latest(query, tenantId);
    if ((previous?.revision ?? 0) !== input.expectedRevision) problem("revision_conflict");
    await checkConfiguration(query, tenantId, requirements, env, false);
    const revision = input.expectedRevision + 1;
    const requirementsDigest = digest(requirements);
    await query(`INSERT INTO public.aca_pilot_revisions (tenant_id,revision,requirements,requirements_digest)
      VALUES ($1,$2,$3::jsonb,$4)`, [tenantId, revision, JSON.stringify(requirements), requirementsDigest]);
    return { status: "proposed", revision, requirementsDigest, operationalAcceptance: "hold" };
  });
}

async function verify(pool, tenantId, input, env) {
  if (!exact(input, ["revision", "requirementsDigest", "approvalRef"]) || !Number.isSafeInteger(input.revision) ||
      input.revision < 1 || typeof input.requirementsDigest !== "string" || !/^[0-9a-f]{64}$/.test(input.requirementsDigest) ||
      typeof input.approvalRef !== "string" || !reference.test(input.approvalRef)) problem("invalid_revision");
  return withTenant(pool, tenantId, async query => {
    const row = await latest(query, tenantId);
    if (!row || row.revision !== input.revision || row.requirements_digest !== input.requirementsDigest ||
        row.verification_digest) problem("revision_conflict");
    const { verificationDigest } = await checkConfiguration(query, tenantId, row.requirements, env, true, true);
    await query(`INSERT INTO public.aca_pilot_verifications (tenant_id,revision,verification_digest,approval_ref)
      VALUES ($1,$2,$3,$4)`, [tenantId, row.revision, verificationDigest, input.approvalRef]);
    return { status: "verified", revision: row.revision, verificationDigest, dispatchAuthority: "not_authorized", operationalAcceptance: "hold" };
  });
}

async function availableKnowledge(query, tenantId) {
  const { rows } = await query(`SELECT id::text AS entry_id FROM public.kb_entries
    WHERE tenant_id=$1 AND embedding IS NOT NULL ORDER BY id DESC LIMIT 100`, [tenantId]);
  return { entryIds: rows.map(row => row.entry_id) };
}

function configuredManagement(env, tenantId) {
  const managed = JSON.parse(env.ACA_PILOT_MANAGED_TENANTS || "[]");
  if (!Array.isArray(managed) || !managed.every(id => Number.isSafeInteger(id) && id > 0)) problem("invalid_pilot_mapping");
  return managed.includes(tenantId);
}

async function persistedEnrollment(query, tenantId) {
  const { rows } = await query("SELECT 1 FROM public.aca_pilot_managed_tenants WHERE tenant_id=$1", [tenantId]);
  return rows.length > 0;
}

async function isManaged(query, tenantId, env) {
  const storage = await pilotPersistence(query);
  if (configuredManagement(env, tenantId)) return true;
  if (storage.has_enrollments && await persistedEnrollment(query, tenantId)) return true;
  return storage.has_revisions && !!await latest(query, tenantId);
}

// Callers hold the tenant lock for the grant and any use of it.
async function connectionGrant(tenantId, request, providerBinding, env, query, sessionSchema, storage) {
  const configured = configuredManagement(env, tenantId);
  if (!storage.has_revisions) {
    return configured || env.ACA_PILOT_READINESS_ENABLED === "true" ? null : { managed: false };
  }
  const row = await latest(query, tenantId);
  const persisted = storage.has_enrollments && await persistedEnrollment(query, tenantId);
  if (!configured && !row && !persisted) return { managed: false };
  if (!storage.has_enrollments) return null;
  if (!persisted) {
    await query(`INSERT INTO public.aca_pilot_managed_tenants(tenant_id) VALUES($1)
      ON CONFLICT DO NOTHING`, [tenantId]);
  }
  if (env.ACA_PILOT_READINESS_ENABLED !== "true" || !releaseApproval(env, tenantId, row) ||
      await isRevoked(query, tenantId, row.revision)) return null;
  const value = row.requirements;
  if (request.workflowId !== value.workflow.id || request.workflowVersion !== value.workflow.version ||
      !value.integration.operations.includes(request.operation)) return false;
  const check = await checkConfiguration(query, tenantId, value, env, true, true);
  if (!providerBinding || check.providerBinding !== providerBinding ||
      check.verificationDigest !== row.verification_digest ||
      (sessionSchema && check.schemaDigest !== digest(sessionSchema)) ||
      (check.scheduling.durableRecovery && env.ACA_SCHEDULING_RECOVERY_ENABLED !== "true")) return false;
  return { managed: true, revision: row.revision, verificationDigest: row.verification_digest };
}

async function revoke(pool, tenantId, input) {
  if (!exact(input, ["revision", "verificationDigest"]) || !Number.isSafeInteger(input.revision) ||
      input.revision < 1 || typeof input.verificationDigest !== "string" || !/^[0-9a-f]{64}$/.test(input.verificationDigest)) {
    problem("invalid_revision");
  }
  return withTenant(pool, tenantId, async query => {
    const row = await latest(query, tenantId);
    if (!row || row.revision !== input.revision || row.verification_digest !== input.verificationDigest) problem("revision_conflict");
    await query(`INSERT INTO public.aca_pilot_dispatch_revocations(tenant_id,revision)
      VALUES ($1,$2) ON CONFLICT DO NOTHING`, [tenantId, input.revision]);
    return { revision: input.revision, dispatchAuthority: "revoked", operationalAcceptance: "hold" };
  });
}

async function hasHistoricalVerification(query, tenantId, proof) {
  const { rows } = await query(`SELECT 1 FROM public.aca_pilot_verifications
    WHERE tenant_id=$1 AND revision=$2 AND verification_digest=$3`, [tenantId, proof.revision, proof.verificationDigest]);
  return rows.length === 1;
}

module.exports = { status, propose, verify, revoke, availableKnowledge, connectionGrant, withTenant, lockTenant, isManaged, hasHistoricalVerification, pilotPersistence };
