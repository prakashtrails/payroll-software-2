import { supabase } from '@/lib/supabase';

// Approval Workflow Engine (20261205_1_approval_workflow_engine.sql).
// Every write goes through the wf_* RPCs; the tables are read-only to clients.
//
// The web build can go live before the migration is applied: reading
// instances then returns nothing (requests behave exactly as before), and the
// settings page says the database part is missing.

const MISSING_FN = /could not find the function|function .* does not exist|PGRST202/i;

/** True when an error means the wf_* functions aren't on the database yet. */
export function isEngineMissing(error) {
  return !!error && (MISSING_FN.test(error.message || '') || error.code === 'PGRST202' || error.code === '42883');
}

/** HR: the workflow for a request type, with every version and its steps. */
export async function getWorkflow(tenantId, workflowType = 'regularize') {
  const { data, error } = await supabase.rpc('wf_get', { p_tenant: tenantId, p_workflow_type: workflowType });
  return { data, error };
}

/** HR: save the steps as a new version; publish = make it live. Returns the version id. */
export async function saveWorkflow(tenantId, { workflowType = 'regularize', name, steps, allowAdminOverride = true, publish = false }) {
  const { data, error } = await supabase.rpc('wf_save', {
    p_tenant: tenantId,
    p_workflow_type: workflowType,
    p_name: name,
    p_steps: steps,
    p_allow_admin_override: allowAdminOverride,
    p_publish: publish,
  });
  if (!error) resetWorkflowUsageCache();
  return { data, error };
}

/** HR: stop routing new requests (running ones finish on their version). */
export async function unpublishWorkflow(tenantId, workflowType = 'regularize') {
  const { error } = await supabase.rpc('wf_unpublish', { p_tenant: tenantId, p_workflow_type: workflowType });
  return { error };
}

/** HR: who would approve a request from this employee (steps = draft being edited, null = live version). */
export async function previewWorkflow(tenantId, profileId, { workflowType = 'regularize', steps = null, daysBack = 1 } = {}) {
  const { data, error } = await supabase.rpc('wf_preview', {
    p_tenant: tenantId,
    p_workflow_type: workflowType,
    p_profile: profileId,
    p_steps: steps,
    p_days_back: daysBack,
  });
  return { data: data || [], error };
}

/**
 * Running/finished workflows for these requests, as { [entityId]: instance }.
 * Never fails the caller: on any error (engine not installed, network) the
 * map is empty and the page falls back to the normal approve/reject.
 */
export async function fetchWorkflowsFor(entityType, entityIds) {
  const ids = [...new Set((entityIds || []).filter(Boolean))];
  if (ids.length === 0) return {};
  const map = {};
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await supabase.rpc('wf_list', { p_entity_type: entityType, p_entity_ids: ids.slice(i, i + 500) });
    if (error) return {};
    for (const wf of data || []) map[wf.entity_id] = wf;
  }
  return map;
}

// Has the signed-in user's company ever saved a workflow? Companies that
// haven't (nearly all of them) skip the wf_list round trips entirely.
// Cached per user for 30 s; any error (table not there yet) counts as no.
let usageCache = { userId: null, at: 0, value: false };
async function companyUsesWorkflows() {
  const { data: { session } = {} } = await supabase.auth.getSession();
  const userId = session?.user?.id || null;
  if (usageCache.userId === userId && Date.now() - usageCache.at < 30_000) return usageCache.value;
  const { data, error } = await supabase.from('workflow_definitions').select('id').limit(1);
  usageCache = { userId, at: Date.now(), value: !error && (data?.length || 0) > 0 };
  return usageCache.value;
}

/** Forget the cached answer (after HR saves the first workflow). */
export function resetWorkflowUsageCache() {
  usageCache = { userId: null, at: 0, value: false };
}

/** Is this request inside a workflow (the engine started one for it)? */
export async function isRoutedByWorkflow(entityType, entityId) {
  if (!entityId || !(await companyUsesWorkflows())) return false;
  const map = await fetchWorkflowsFor(entityType, [entityId]);
  return !!map[entityId];
}

/** Adds `workflow` (or null) to each row by id. */
export async function attachWorkflows(entityType, rows) {
  if (!rows?.length) return rows || [];
  if (!(await companyUsesWorkflows())) return rows.map((r) => ({ ...r, workflow: null }));
  const map = await fetchWorkflowsFor(entityType, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, workflow: map[r.id] || null }));
}

// ── Delegations (approval_delegations, Phase 1 table) ───────────────────────
// While one is active, the delegate approves the delegator's workflow steps.
// RLS: the person themselves or HR may add / remove one.

/** Delegations that haven't ended yet, soonest first, with both names. */
export async function listDelegations(tenantId) {
  const { data, error } = await supabase
    .from('approval_delegations')
    .select('id, delegator_id, delegate_id, starts_at, ends_at, scope, created_at')
    .eq('tenant_id', tenantId)
    .gt('ends_at', new Date().toISOString())
    .order('starts_at');
  return { data: data || [], error };
}

/** fromDate / toDate are YYYY-MM-DD, whole days in IST. scope: 'ALL' or 'regularize'. */
export async function addDelegation(tenantId, { delegatorId, delegateId, fromDate, toDate, scope = 'ALL' }) {
  const { error } = await supabase.from('approval_delegations').insert({
    tenant_id: tenantId,
    delegator_id: delegatorId,
    delegate_id: delegateId,
    starts_at: `${fromDate}T00:00:00+05:30`,
    ends_at: `${toDate}T23:59:59+05:30`,
    scope,
  });
  return { error };
}

export async function removeDelegation(id) {
  const { error } = await supabase.from('approval_delegations').delete().eq('id', id);
  return { error };
}

/**
 * Approve or reject the current step. Returns { status } where status is
 * 'pending' (moved to the next step), 'approved' or 'rejected'.
 */
export async function actOnWorkflow(instanceId, approve, comment = null) {
  const { data, error } = await supabase.rpc('wf_act', {
    p_instance: instanceId,
    p_action: approve ? 'approve' : 'reject',
    p_comment: comment,
  });
  return { status: data?.status || null, error };
}
