import { useCallback, useEffect, useMemo, useState } from 'react';
import Header from '@/components/Header';
import { showToast } from '@/components/Toast';
import { useAuth } from '@/context/AuthContext';
import { useOutletView } from '@/context/OutletViewContext';
import { listActiveEmployees } from '@/services/employeeService';
import { listDepartments } from '@/services/tenantService';
import {
  getWorkflow, saveWorkflow, unpublishWorkflow, previewWorkflow, isEngineMissing,
  listDelegations, addDelegation, removeDelegation,
} from '@/services/workflowService';
import { fullName, todayStr } from '@/lib/helpers';
import {
  APPROVER_TYPES, CONDITION_FIELDS, ROLE_OPTIONS, MAX_STEPS, opsForField, fieldKind,
  blankStep, blankCondition, describeApprover, describeCondition, validateSteps, toStepPayload, fromVersionSteps,
} from '@/lib/workflow';

const DEFAULT_STEPS = [blankStep(1), { ...blankStep(2), name: 'HR' }];

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }) : '—');

/**
 * Settings → Approval Workflows (feature 'approval_workflows', 20261205_1).
 * HR builds the approval route for Regularize requests, tests it on an
 * employee, saves drafts and publishes versions.
 */
export default function ApprovalWorkflowsPage() {
  const { tenant } = useAuth();
  const { outlets } = useOutletView();

  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [wf, setWf] = useState(null);             // wf_get result
  const [name, setName] = useState('Regularize approval');
  const [steps, setSteps] = useState(DEFAULT_STEPS);
  const [allowOverride, setAllowOverride] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const [employees, setEmployees] = useState([]);
  const [departments, setDepartments] = useState([]);

  const [testEmp, setTestEmp] = useState('');
  const [testDays, setTestDays] = useState(1);
  const [testResult, setTestResult] = useState(null);
  const [testing, setTesting] = useState(false);

  const versions = wf?.versions || [];
  const live = versions.find((v) => v.status === 'published') || null;
  const draft = versions.find((v) => v.status === 'draft') || null;

  const loadIntoEditor = (version) => {
    if (!version) return;
    setSteps(fromVersionSteps(version.steps));
    setAllowOverride(version.allow_admin_override !== false);
    setDirty(false);
    setTestResult(null);
  };

  const load = useCallback(async () => {
    if (!tenant) return;
    setLoading(true);
    const { data, error } = await getWorkflow(tenant.id, 'regularize');
    setLoading(false);
    if (error) {
      if (isEngineMissing(error)) setMissing(true);
      else showToast(error.message, 'error');
      return;
    }
    setMissing(false);
    setWf(data);
    if (data?.definition?.name) setName(data.definition.name);
    const vs = data?.versions || [];
    const start = vs.find((v) => v.status === 'draft') || vs.find((v) => v.status === 'published');
    if (start) loadIntoEditor(start);
  }, [tenant]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!tenant) return;
    listActiveEmployees(tenant.id).then(({ data }) => setEmployees(data || []));
    listDepartments(tenant.id).then(({ data }) => setDepartments((data || []).map((d) => d.name).filter(Boolean)));
  }, [tenant]);

  const personName = useMemo(() => {
    const m = Object.fromEntries(employees.map((e) => [e.id, fullName(e)]));
    return (id) => m[id] || '';
  }, [employees]);

  // ── editor ops ──
  const edit = (fn) => { setSteps((prev) => fn(prev.map((s) => ({ ...s, conditions: [...(s.conditions || [])] })))); setDirty(true); setTestResult(null); };
  const setStep = (i, patch) => edit((p) => { p[i] = { ...p[i], ...patch }; return p; });
  const addStep = () => edit((p) => [...p, blankStep(p.length + 1)]);
  const removeStep = (i) => edit((p) => p.filter((_, idx) => idx !== i));
  const moveStep = (i, d) => edit((p) => { const j = i + d; if (j < 0 || j >= p.length) return p; [p[i], p[j]] = [p[j], p[i]]; return p; });
  const addCond = (i) => edit((p) => { p[i].conditions.push(blankCondition()); return p; });
  const setCond = (i, k, patch) => edit((p) => {
    const c = { ...p[i].conditions[k], ...patch };
    if (patch.field) { // new field: reset op/value to something valid for it
      c.op = opsForField(patch.field)[0].value;
      const kind = fieldKind(patch.field);
      c.value = kind === 'number' ? 3 : kind === 'bool' ? true : kind === 'role' ? 'employee' : kind === 'outlet' ? (outlets[0]?.id || '') : (departments[0] || '');
    }
    p[i].conditions[k] = c;
    return p;
  });
  const removeCond = (i, k) => edit((p) => { p[i].conditions = p[i].conditions.filter((_, idx) => idx !== k); return p; });

  const errors = validateSteps(steps);

  const save = async (publish) => {
    if (errors.length) return showToast(errors[0], 'error');
    if (publish && !window.confirm(live
      ? `Publish this as version ${(versions[0]?.version_no || 0) + (draft ? 0 : 1)}? New regularize requests will follow it; requests already in progress keep the route they started with.`
      : 'Publish? From now on every new pending regularize request follows this route.')) return;
    setSaving(true);
    const { error } = await saveWorkflow(tenant.id, {
      workflowType: 'regularize', name, steps: toStepPayload(steps), allowAdminOverride: allowOverride, publish,
    });
    setSaving(false);
    if (error) return showToast(error.message, 'error');
    showToast(publish ? 'Workflow published' : 'Draft saved', 'success');
    setDirty(false);
    load();
  };

  const turnOff = async () => {
    if (!window.confirm('Turn the workflow off? New regularize requests go back to the usual manager / HR approval. Requests already in progress finish on their route.')) return;
    setSaving(true);
    const { error } = await unpublishWorkflow(tenant.id, 'regularize');
    setSaving(false);
    if (error) return showToast(error.message, 'error');
    showToast('Workflow turned off', 'info');
    load();
  };

  const runTest = async () => {
    if (!testEmp) return showToast('Pick an employee to test with', 'error');
    if (errors.length) return showToast(errors[0], 'error');
    setTesting(true);
    const { data, error } = await previewWorkflow(tenant.id, testEmp, {
      workflowType: 'regularize', steps: toStepPayload(steps), daysBack: Number(testDays) || 0,
    });
    setTesting(false);
    if (error) return showToast(error.message, 'error');
    setTestResult(data);
  };

  if (loading) {
    return (
      <>
        <Header title="Approval Workflows" breadcrumb="Settings" />
        <div className="page-content"><div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}><div className="spinner" style={{ margin: '0 auto 16px' }} />Loading…</div></div>
      </>
    );
  }

  if (missing) {
    return (
      <>
        <Header title="Approval Workflows" breadcrumb="Settings" />
        <div className="page-content">
          <div className="card"><div className="card-body" style={{ color: 'var(--text-secondary)' }}>
            <i className="fas fa-database" style={{ marginRight: 8, color: 'var(--warning)' }} />
            The approval workflow engine is not installed on the database yet (migration <code>20261205_1_approval_workflow_engine.sql</code>).
            Regularize requests keep the usual manager / HR approval until it is.
          </div></div>
        </div>
      </>
    );
  }

  return (
    <>
      <Header title="Approval Workflows" breadcrumb="Settings — who approves Regularize requests, step by step" />
      <div className="page-content">

        {/* Status */}
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-body" style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 260 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                Regularize requests:{' '}
                {live
                  ? <span className="badge badge-success">Live — version {live.version_no}</span>
                  : <span className="badge badge-secondary">Off — usual manager / HR approval</span>}
                {draft && <span className="badge badge-warning" style={{ marginLeft: 6 }}>Unpublished draft</span>}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {live
                  ? <>Published {fmtDate(live.published_at)}{live.created_by_name ? ` by ${live.created_by_name}` : ''} · {live.instances} request{live.instances === 1 ? '' : 's'} routed</>
                  : 'Build the route below and publish it to start.'}
              </div>
              {wf && wf.feature_on === false && (
                <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 6 }}>
                  Approval Workflows is switched off for this company in Toggle Services, so a published route is not used until it is switched on.
                </div>
              )}
            </div>
            {live && <button className="btn btn-outline" disabled={saving} onClick={turnOff}><i className="fas fa-power-off" /> Turn off</button>}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(280px, 1fr)', gap: 16, alignItems: 'start' }}>
          {/* Editor */}
          <div className="card">
            <div className="card-header">
              <h3>Route {dirty && <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--warning)' }}>· unsaved changes</span>}</h3>
              <div style={{ display: 'flex', gap: 6 }}>
                {live && draft && <button className="btn btn-outline btn-sm" onClick={() => loadIntoEditor(live)}>Load live version</button>}
                {draft && <button className="btn btn-outline btn-sm" onClick={() => loadIntoEditor(draft)}>Load draft</button>}
              </div>
            </div>
            <div className="card-body">
              <div className="form-group">
                <label className="form-label">Name</label>
                <input className="form-input" value={name} maxLength={80} onChange={(e) => { setName(e.target.value); setDirty(true); }} />
              </div>

              {steps.map((s, i) => (
                <div key={i} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, marginBottom: 10 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                    <span className="badge badge-secondary">Step {i + 1}</span>
                    <input className="form-input" style={{ flex: 1 }} value={s.name} maxLength={60} placeholder="Step name, e.g. Manager"
                      onChange={(e) => setStep(i, { name: e.target.value })} />
                    <button className="btn btn-outline btn-icon btn-sm" title="Move up" disabled={i === 0} onClick={() => moveStep(i, -1)}><i className="fas fa-arrow-up" /></button>
                    <button className="btn btn-outline btn-icon btn-sm" title="Move down" disabled={i === steps.length - 1} onClick={() => moveStep(i, 1)}><i className="fas fa-arrow-down" /></button>
                    <button className="btn btn-outline btn-icon btn-sm" title="Remove step" style={{ color: 'var(--danger)' }} disabled={steps.length === 1} onClick={() => removeStep(i)}><i className="fas fa-trash" /></button>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <select className="form-select" style={{ flex: 1, minWidth: 200 }} value={s.approver_type}
                      onChange={(e) => setStep(i, { approver_type: e.target.value, approver_profile_id: null })}>
                      {APPROVER_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                    {s.approver_type === 'SPECIFIC_PERSON' && (
                      <select className="form-select" style={{ flex: 1, minWidth: 200 }} value={s.approver_profile_id || ''}
                        onChange={(e) => setStep(i, { approver_profile_id: e.target.value || null })}>
                        <option value="">Pick a person…</option>
                        {employees.map((e) => <option key={e.id} value={e.id}>{fullName(e)}{e.designation ? ` — ${e.designation}` : ''}</option>)}
                      </select>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                    {APPROVER_TYPES.find((t) => t.value === s.approver_type)?.hint}
                  </div>

                  {/* Conditions */}
                  <div style={{ marginTop: 10 }}>
                    {(s.conditions || []).length === 0 && (
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Applies to every request.</div>
                    )}
                    {(s.conditions || []).map((c, k) => {
                      const kind = fieldKind(c.field);
                      return (
                        <div key={k} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 12, color: 'var(--text-muted)', width: 44 }}>{k === 0 ? 'Only if' : 'and'}</span>
                          <select className="form-select" style={{ flex: 2, minWidth: 160 }} value={c.field} onChange={(e) => setCond(i, k, { field: e.target.value })}>
                            {CONDITION_FIELDS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                          </select>
                          <select className="form-select" style={{ flex: 1, minWidth: 100 }} value={c.op} onChange={(e) => setCond(i, k, { op: e.target.value })}>
                            {opsForField(c.field).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                          {kind === 'number' && (
                            <input className="form-input" type="number" min={0} style={{ width: 90 }} value={c.value}
                              onChange={(e) => setCond(i, k, { value: e.target.value })} />
                          )}
                          {kind === 'bool' && (
                            <select className="form-select" style={{ width: 90 }} value={String(c.value)} onChange={(e) => setCond(i, k, { value: e.target.value === 'true' })}>
                              <option value="true">Yes</option><option value="false">No</option>
                            </select>
                          )}
                          {kind === 'role' && (
                            <select className="form-select" style={{ flex: 1, minWidth: 120 }} value={c.value} onChange={(e) => setCond(i, k, { value: e.target.value })}>
                              {ROLE_OPTIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                            </select>
                          )}
                          {kind === 'outlet' && (
                            <select className="form-select" style={{ flex: 1, minWidth: 140 }} value={c.value || ''} onChange={(e) => setCond(i, k, { value: e.target.value })}>
                              <option value="">Pick an outlet…</option>
                              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                            </select>
                          )}
                          {kind === 'department' && (
                            <select className="form-select" style={{ flex: 1, minWidth: 140 }} value={c.value || ''} onChange={(e) => setCond(i, k, { value: e.target.value })}>
                              <option value="">Pick a department…</option>
                              {departments.map((d) => <option key={d} value={d}>{d}</option>)}
                            </select>
                          )}
                          <button className="btn btn-outline btn-icon btn-sm" title="Remove condition" onClick={() => removeCond(i, k)}><i className="fas fa-times" /></button>
                        </div>
                      );
                    })}
                    <button className="btn btn-outline btn-sm" onClick={() => addCond(i)}><i className="fas fa-filter" /> Add condition</button>
                  </div>
                </div>
              ))}

              {steps.length < MAX_STEPS && (
                <button className="btn btn-outline btn-sm" onClick={addStep}><i className="fas fa-plus" /> Add step</button>
              )}

              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 16, fontSize: 13 }}>
                <input type="checkbox" checked={allowOverride} onChange={(e) => { setAllowOverride(e.target.checked); setDirty(true); }} style={{ marginTop: 3 }} />
                <span>HR can decide at any step (override). The override approves or rejects the whole request and is recorded as an HR override.</span>
              </label>

              {errors.length > 0 && (
                <div style={{ marginTop: 12, fontSize: 12, color: 'var(--danger)' }}>
                  {errors.map((e) => <div key={e}><i className="fas fa-exclamation-circle" style={{ marginRight: 6 }} />{e}</div>)}
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
                <button className="btn btn-outline" disabled={saving || errors.length > 0} onClick={() => save(false)}>Save draft</button>
                <button className="btn btn-primary" disabled={saving || errors.length > 0} onClick={() => save(true)}>
                  {saving ? 'Saving…' : 'Publish'}
                </button>
              </div>
            </div>
          </div>

          {/* Test + how it works */}
          <div>
            <div className="card" style={{ marginBottom: 16 }}>
              <div className="card-header"><h3>Test the route</h3></div>
              <div className="card-body">
                <div className="form-group">
                  <label className="form-label">Employee</label>
                  <select className="form-select" value={testEmp} onChange={(e) => { setTestEmp(e.target.value); setTestResult(null); }}>
                    <option value="">Pick an employee…</option>
                    {employees.map((e) => <option key={e.id} value={e.id}>{fullName(e)}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">Correcting a day this many days back</label>
                  <input className="form-input" type="number" min={0} value={testDays} onChange={(e) => { setTestDays(e.target.value); setTestResult(null); }} />
                </div>
                <button className="btn btn-outline btn-sm" disabled={testing} onClick={runTest}>
                  <i className="fas fa-vial" /> {testing ? 'Testing…' : 'Test the steps above'}
                </button>
                {testResult && (
                  <ol style={{ margin: '12px 0 0', paddingLeft: 18, fontSize: 13 }}>
                    {testResult.map((r) => (
                      <li key={r.step_order} style={{ marginBottom: 6, color: r.included && r.approver_names.length ? 'inherit' : 'var(--text-muted)' }}>
                        <strong>{r.name}</strong>{r.fallback ? ' (added)' : ''}:{' '}
                        {!r.included ? 'left out — its conditions are not met'
                          : r.approver_names.length ? r.approver_names.join(', ')
                          : 'skipped — no one to approve'}
                      </li>
                    ))}
                    {testResult.every((r) => !r.included || !r.approver_names.length) && (
                      <li style={{ color: 'var(--danger)' }}>No one can approve: the request would use the usual manager / HR approval.</li>
                    )}
                  </ol>
                )}
              </div>
            </div>

            <div className="card">
              <div className="card-header"><h3>How it works</h3></div>
              <div className="card-body" style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                <ul style={{ margin: 0, paddingLeft: 16 }}>
                  <li>Each new <b>pending</b> regularize request follows the live route; the approvers are fixed when it is submitted.</li>
                  <li>Approvers act one step at a time on the Regularize page; the last approval applies the day, the same as today.</li>
                  <li>A step with no one to approve (e.g. no manager set) is skipped. If no step has anyone, HR approves.</li>
                  <li>Nobody approves their own request. If the same person is on two steps in a row, one approval covers both.</li>
                  <li>Away? A delegation (below) hands someone's steps to another person for those dates.</li>
                  <li>Requests auto-approved by the monthly self-approval quota skip the route. To route every request, turn regularize auto-approval off.</li>
                  <li>Requests in a route must be approved here on the web; the mobile app's old approve button is refused for them.</li>
                </ul>
              </div>
            </div>
          </div>
        </div>

        <DelegationsCard tenantId={tenant.id} employees={employees} />

        {/* Versions */}
        {versions.length > 0 && (
          <div className="card" style={{ marginTop: 16 }}>
            <div className="card-header"><h3>Versions</h3></div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Version</th><th>Status</th><th>Steps</th><th>Saved</th><th>Requests</th><th /></tr></thead>
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.id}>
                      <td>v{v.version_no}</td>
                      <td>
                        <span className={`badge ${v.status === 'published' ? 'badge-success' : v.status === 'draft' ? 'badge-warning' : 'badge-secondary'}`}>
                          {v.status === 'published' ? 'Live' : v.status === 'draft' ? 'Draft' : 'Old'}
                        </span>
                      </td>
                      <td style={{ fontSize: 12, whiteSpace: 'normal' }}>
                        {v.steps.map((s) => (
                          <div key={s.step_order}>
                            {s.step_order}. <b>{s.name}</b> — {describeApprover(s, s.approver_profile_name || personName(s.approver_profile_id))}
                            {(s.conditions || []).length > 0 && (
                              <span style={{ color: 'var(--text-muted)' }}> (only if {s.conditions.map((c) => describeCondition(c, { outlets })).join(' and ')})</span>
                            )}
                          </div>
                        ))}
                      </td>
                      <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{fmtDate(v.published_at || v.created_at)}<div style={{ color: 'var(--text-muted)' }}>{v.created_by_name || ''}</div></td>
                      <td>{v.instances}</td>
                      <td><button className="btn btn-outline btn-sm" onClick={() => { loadIntoEditor(v); setDirty(true); }}>Copy to editor</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

/**
 * Approval delegations: while one runs, the delegate approves the other
 * person's workflow steps (e.g. a manager on leave). HR sets them here;
 * the database lets only the person themselves or HR add one.
 */
function DelegationsCard({ tenantId, employees }) {
  const [rows, setRows] = useState([]);
  const [form, setForm] = useState({ delegatorId: '', delegateId: '', fromDate: todayStr(), toDate: todayStr(), scope: 'ALL' });
  const [busy, setBusy] = useState(false);

  const nameOf = useMemo(() => {
    const m = Object.fromEntries(employees.map((e) => [e.id, fullName(e)]));
    return (id) => m[id] || 'Someone who has left';
  }, [employees]);

  const load = useCallback(async () => {
    const { data, error } = await listDelegations(tenantId);
    if (!error) setRows(data);
  }, [tenantId]);
  useEffect(() => { load(); }, [load]);

  const add = async () => {
    if (!form.delegatorId || !form.delegateId) return showToast('Pick both people', 'error');
    if (form.delegatorId === form.delegateId) return showToast('Pick two different people', 'error');
    if (!form.fromDate || !form.toDate || form.toDate < form.fromDate) return showToast('The end date must be on or after the start date', 'error');
    setBusy(true);
    const { error } = await addDelegation(tenantId, form);
    setBusy(false);
    if (error) return showToast(error.message, 'error');
    showToast('Delegation added', 'success');
    setForm((f) => ({ ...f, delegatorId: '', delegateId: '' }));
    load();
  };

  const remove = async (id) => {
    if (!window.confirm('Remove this delegation? Steps go back to the original approver.')) return;
    const { error } = await removeDelegation(id);
    if (error) return showToast(error.message, 'error');
    load();
  };

  const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="card-header"><h3>Delegations</h3></div>
      <div className="card-body">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="form-group" style={{ flex: 2, minWidth: 180, marginBottom: 0 }}>
            <label className="form-label">Approvals of</label>
            <select className="form-select" value={form.delegatorId} onChange={(e) => setForm({ ...form, delegatorId: e.target.value })}>
              <option value="">Pick a person…</option>
              {employees.map((e) => <option key={e.id} value={e.id}>{fullName(e)}</option>)}
            </select>
          </div>
          <div className="form-group" style={{ flex: 2, minWidth: 180, marginBottom: 0 }}>
            <label className="form-label">Go to</label>
            <select className="form-select" value={form.delegateId} onChange={(e) => setForm({ ...form, delegateId: e.target.value })}>
              <option value="">Pick a person…</option>
              {employees.map((e) => <option key={e.id} value={e.id}>{fullName(e)}</option>)}
            </select>
          </div>
          <div className="form-group" style={{ minWidth: 140, marginBottom: 0 }}>
            <label className="form-label">From</label>
            <input className="form-input" type="date" value={form.fromDate} onChange={(e) => setForm({ ...form, fromDate: e.target.value })} />
          </div>
          <div className="form-group" style={{ minWidth: 140, marginBottom: 0 }}>
            <label className="form-label">To</label>
            <input className="form-input" type="date" value={form.toDate} onChange={(e) => setForm({ ...form, toDate: e.target.value })} />
          </div>
          <div className="form-group" style={{ minWidth: 150, marginBottom: 0 }}>
            <label className="form-label">For</label>
            <select className="form-select" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
              <option value="ALL">All approvals</option>
              <option value="regularize">Regularize only</option>
            </select>
          </div>
          <button className="btn btn-primary" disabled={busy} onClick={add}><i className="fas fa-plus" /> Add</button>
        </div>

        {rows.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 12 }}>No current or upcoming delegations.</div>
        ) : (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead><tr><th>Approvals of</th><th>Go to</th><th>Dates</th><th>For</th><th /></tr></thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id}>
                    <td>{nameOf(d.delegator_id)}</td>
                    <td>{nameOf(d.delegate_id)}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDay(d.starts_at)} – {fmtDay(d.ends_at)}</td>
                    <td>{d.scope === 'ALL' ? 'All approvals' : 'Regularize'}</td>
                    <td><button className="btn btn-outline btn-icon btn-sm" style={{ color: 'var(--danger)' }} title="Remove" onClick={() => remove(d.id)}><i className="fas fa-trash" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
