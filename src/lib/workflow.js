// Approval Workflow Engine (20261205_1) — labels, validation and display
// helpers shared by the Approval Workflows settings page and the request
// pages. Pure: no Supabase, no '@/' imports (tests/unit loads it directly).
// The database re-validates everything in wf_validate_steps().

export const MAX_STEPS = 10;

export const APPROVER_TYPES = [
  { value: 'MANAGER',         label: "Employee's manager",       hint: 'Their reporting manager (Org Structure, else the manager on their profile).' },
  { value: 'SKIP_MANAGER',    label: "Manager's manager",        hint: 'One level above their manager.' },
  { value: 'DEPARTMENT_HEAD', label: 'Department head',          hint: 'Their department head (HOD on their profile).' },
  { value: 'HR',              label: 'HR',                       hint: 'Any HR admin of the company can act.' },
  { value: 'SPECIFIC_PERSON', label: 'A named person',           hint: 'Always the same person, e.g. the plant head.' },
];

const TYPE_LABEL = Object.fromEntries(APPROVER_TYPES.map((t) => [t.value, t.label]));

/** Fields a step's conditions can test (wf_payload in the migration). */
export const CONDITION_FIELDS = [
  { value: 'days_back',      label: 'Days since the day being corrected', kind: 'number' },
  { value: 'department',     label: 'Department',                         kind: 'department' },
  { value: 'outlet_id',      label: 'Outlet',                             kind: 'outlet' },
  { value: 'requester_role', label: 'Employee role',                      kind: 'role' },
  { value: 'has_clock_in',   label: 'Clock In given',                     kind: 'bool' },
  { value: 'has_clock_out',  label: 'Clock Out given',                    kind: 'bool' },
];

const OPS_BY_KIND = {
  number:     [['gt', 'more than'], ['gte', 'at least'], ['lt', 'less than'], ['lte', 'at most'], ['eq', 'exactly']],
  department: [['eq', 'is'], ['neq', 'is not']],
  outlet:     [['eq', 'is'], ['neq', 'is not']],
  role:       [['eq', 'is'], ['neq', 'is not']],
  bool:       [['eq', 'is']],
};

export const ROLE_OPTIONS = [
  { value: 'employee', label: 'Employee' }, { value: 'manager', label: 'Manager' },
  { value: 'hod', label: 'HOD' }, { value: 'admin', label: 'HR' },
];

export function fieldKind(field) {
  return CONDITION_FIELDS.find((f) => f.value === field)?.kind || 'number';
}

export function opsForField(field) {
  return OPS_BY_KIND[fieldKind(field)].map(([value, label]) => ({ value, label }));
}

export function blankCondition() {
  return { field: 'days_back', op: 'gt', value: 3 };
}

export function blankStep(order = 1) {
  return { name: order === 1 ? 'Manager' : `Step ${order}`, approver_type: order === 1 ? 'MANAGER' : 'HR', approver_profile_id: null, conditions: [] };
}

/** "Days since the day being corrected more than 3", "Outlet is Factory". */
export function describeCondition(c, { outlets = [] } = {}) {
  const field = CONDITION_FIELDS.find((f) => f.value === c?.field);
  if (!field) return 'Unknown condition';
  const op = OPS_BY_KIND[field.kind].find(([v]) => v === c.op)?.[1] || c.op;
  let value = c.value;
  if (field.kind === 'outlet') value = outlets.find((o) => o.id === c.value)?.name || 'an outlet';
  if (field.kind === 'role') value = ROLE_OPTIONS.find((r) => r.value === c.value)?.label || c.value;
  if (field.kind === 'bool') value = (c.value === true || c.value === 'true') ? 'yes' : 'no';
  if (field.kind === 'number') value = `${c.value} day${Number(c.value) === 1 ? '' : 's'}`;
  return `${field.label} ${op} ${value}`;
}

/** "Employee's manager", "A named person: Priya Shah". */
export function describeApprover(step, personName) {
  const label = TYPE_LABEL[step?.approver_type] || 'Unknown approver';
  return step?.approver_type === 'SPECIFIC_PERSON' && personName ? `${label}: ${personName}` : label;
}

/**
 * Problems with the steps as a list of messages (empty = fine). Mirrors
 * wf_validate_steps so HR sees them before saving.
 */
export function validateSteps(steps) {
  const errors = [];
  if (!Array.isArray(steps) || steps.length === 0) return ['Add at least one step.'];
  if (steps.length > MAX_STEPS) errors.push(`A workflow can have at most ${MAX_STEPS} steps.`);
  steps.forEach((s, i) => {
    const n = i + 1;
    if (!TYPE_LABEL[s?.approver_type]) errors.push(`Step ${n}: pick who approves.`);
    if (s?.approver_type === 'SPECIFIC_PERSON' && !s.approver_profile_id) errors.push(`Step ${n}: pick the person who approves.`);
    (s?.conditions || []).forEach((c) => {
      const kind = CONDITION_FIELDS.find((f) => f.value === c?.field)?.kind;
      const opOk = kind && OPS_BY_KIND[kind].some(([v]) => v === c.op);
      const empty = c?.value === undefined || c?.value === null || c?.value === '';
      const badNumber = kind === 'number' && !empty && !Number.isFinite(Number(c.value));
      if (!kind || !opOk || empty || badNumber) errors.push(`Step ${n}: a condition is incomplete.`);
    });
  });
  return [...new Set(errors)];
}

/** The steps as wf_save / wf_preview expect them. */
export function toStepPayload(steps) {
  return (steps || []).map((s, i) => ({
    step_order: i + 1,
    name: (s.name || '').trim() || `Step ${i + 1}`,
    approver_type: s.approver_type,
    approver_profile_id: s.approver_type === 'SPECIFIC_PERSON' ? (s.approver_profile_id || null) : null,
    conditions: (s.conditions || []).map((c) => ({
      field: c.field,
      op: c.op,
      value: fieldKind(c.field) === 'number' ? Number(c.value)
        : fieldKind(c.field) === 'bool' ? (c.value === true || c.value === 'true')
        : c.value,
    })),
  }));
}

/** Steps from a saved version, in the shape the editor works with. */
export function fromVersionSteps(steps) {
  return (steps || []).map((s) => ({
    name: s.name,
    approver_type: s.approver_type,
    approver_profile_id: s.approver_profile_id || null,
    conditions: Array.isArray(s.conditions) ? s.conditions : [],
  }));
}

// ── Running instances (wf_list rows) ────────────────────────────────────────

/** Steps that are part of the route (skipped ones don't count). */
function routeSteps(wf) {
  return (wf?.steps || []).filter((s) => s.status !== 'skipped');
}

export function currentStep(wf) {
  return (wf?.steps || []).find((s) => s.step_order === wf?.current_step_order) || null;
}

/** "Step 2 of 3 · HR" for a pending instance; null otherwise. */
export function workflowProgressLabel(wf) {
  if (!wf || wf.status !== 'pending') return null;
  const steps = routeSteps(wf);
  const cur = currentStep(wf);
  if (!cur) return null;
  const pos = steps.findIndex((s) => s.step_order === cur.step_order) + 1;
  return `Step ${pos} of ${steps.length} · ${cur.name}`;
}

/** Who the request is waiting for, e.g. "Manoj Mgr" or "Hema HR, Harsh HR". */
export function waitingFor(wf) {
  const cur = currentStep(wf);
  if (!cur || wf.status !== 'pending') return '';
  const names = (cur.approvers || []).filter(Boolean);
  return names.length ? names.join(', ') : cur.name;
}

/** True when the signed-in user may approve/reject this pending instance. */
export function canActOnWorkflow(wf) {
  return !!wf && wf.status === 'pending' && (wf.act_as === 'approver' || wf.act_as === 'override');
}

export const STEP_STATUS = {
  approved:  { label: 'Approved',  icon: 'fa-check-circle',  color: 'var(--success)' },
  rejected:  { label: 'Rejected',  icon: 'fa-times-circle',  color: 'var(--danger)' },
  pending:   { label: 'Waiting',   icon: 'fa-hourglass-half', color: 'var(--warning)' },
  waiting:   { label: 'Next',      icon: 'fa-circle',        color: 'var(--text-muted)' },
  skipped:   { label: 'Skipped',   icon: 'fa-forward',       color: 'var(--text-muted)' },
  cancelled: { label: 'Not needed', icon: 'fa-minus-circle', color: 'var(--text-muted)' },
};
