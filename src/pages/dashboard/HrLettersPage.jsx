import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Header from '@/components/Header';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import LetterSheet, { LetterToolbar, printLetter, useCaretInsert } from '@/components/hrLetters/LetterSheet';
import { useAuth } from '@/context/AuthContext';
import { useOutletView } from '@/context/OutletViewContext';
import {
  listLetterEmployees, listLetterTemplates, saveLetterTemplate, deleteLetterTemplate,
  listIssuedLetters, issueLetters, emailLetters,
} from '@/services/hrLetterService';
import { fetchTenantAttendanceInRange } from '@/services/attendanceService';
import { api, ApiError } from '@/crew/lib/api';
import { fmtNum, monthLabel } from '@/crew/lib/kpis';
import {
  LETTER_TYPES, LETTER_TYPE_KEYS, LETTER_FIELDS, DEFAULT_TEMPLATES, letterheadFor, letterCompanyName,
  renderLetter, buildLetterFields, validateBatch, summarizeAttendance, attendanceDetailsHtml,
  pipEndDate, addDays, isRealEmail, letterSubject, unknownPlaceholders, sanitizeLetterHtml, fmtLetterDate,
  concernLines as concernLinesOf,
} from '@/lib/hrLetters';
import { fullName, todayStr, isRaniwalaTenant, isRaniwalaNonPayrollLogin } from '@/lib/helpers';

const EMAIL_BADGE = {
  sent: ['badge-success', 'Emailed'],
  failed: ['badge-danger', 'Email failed'],
  skipped: ['badge-secondary', 'No email'],
  pending: ['badge-warning', 'Not emailed yet'],
};

/** First and last day of last month. */
function lastMonthRange() {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const last = new Date(now.getFullYear(), now.getMonth(), 0);
  const s = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return [s(first), s(last)];
}

const HEALTH_COLOR = { green: 'var(--success)', amber: 'var(--warning, #f59e0b)', red: 'var(--danger)' };

/** One KPI as a line of the PIP's "Areas of Improvement" (and so a PIP goal). */
function kpiConcernLine(row, period) {
  const k = row.kpi;
  const unit = k.unit || '';
  const actual = row.entry?.notApplicable ? null : row.entry?.actual ?? null;
  if (row.achievement == null) {
    return actual == null
      ? `${k.title} (${k.key}) — no result reported for ${monthLabel(period)}${row.target != null ? ` against a target of ${fmtNum(row.target, unit)}` : ''}`
      : `${k.title} (${k.key}) — ${fmtNum(actual, unit)} in ${monthLabel(period)}`;
  }
  return `${k.title} (${k.key}) — ${Math.round(row.achievement)}% of target in ${monthLabel(period)} (${fmtNum(actual, unit)} against ${fmtNum(row.target, unit)})`;
}

const signatoryKey = (tenantId) => `hrLetters.signatory.${tenantId}`;

export default function HrLettersPage() {
  const { tenant, profile } = useAuth();
  const { selectedOutletId } = useOutletView();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'issue';
  const setTab = (t) => setParams(t === 'issue' ? {} : { tab: t });

  const letterhead = letterheadFor(tenant);
  const companyName = letterCompanyName(tenant);

  const [employees, setEmployees] = useState([]);
  const [templates, setTemplates] = useState({});
  const [loading, setLoading] = useState(true);

  const loadBase = useCallback(async () => {
    if (!tenant?.id) return;
    setLoading(true);
    const [empRes, tplRes] = await Promise.all([listLetterEmployees(tenant.id), listLetterTemplates(tenant.id)]);
    if (empRes.error) showToast('Could not load employees: ' + empRes.error.message, 'error');
    if (tplRes.error) showToast('Could not load letter templates: ' + tplRes.error.message, 'error');
    setEmployees(empRes.data);
    setTemplates(Object.fromEntries(tplRes.data.map((t) => [t.letter_type, t])));
    setLoading(false);
  }, [tenant?.id]);

  useEffect(() => { loadBase(); }, [loadBase]);

  const templateFor = (type) => templates[type]?.body_html || DEFAULT_TEMPLATES[type];
  const subjectFor = (type) => templates[type]?.subject || letterSubject(type, companyName);

  return (
    <>
      <Header title="Warning Letters & PIP" breadcrumb="Issue Attendance Warning and PIP letters to employees — app + email" />
      <div className="tab-bar-wrap">
        <div className="tabs">
          <button className={`tab-btn ${tab === 'issue' ? 'active' : ''}`} onClick={() => setTab('issue')}><i className="fas fa-paper-plane" /> Issue Letter</button>
          <button className={`tab-btn ${tab === 'issued' ? 'active' : ''}`} onClick={() => setTab('issued')}><i className="fas fa-folder-open" /> Issued Letters</button>
          <button className={`tab-btn ${tab === 'templates' ? 'active' : ''}`} onClick={() => setTab('templates')}><i className="fas fa-pen-to-square" /> Letter Formats</button>
        </div>
      </div>
      <div className="page-content" style={{ paddingTop: 12 }}>
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}><div className="spinner" style={{ margin: '0 auto 16px' }} />Loading…</div>
        ) : tab === 'templates' ? (
          <TemplatesTab
            tenant={tenant} profile={profile} templates={templates} letterhead={letterhead}
            companyName={companyName} onSaved={loadBase}
          />
        ) : tab === 'issued' ? (
          <IssuedTab tenant={tenant} />
        ) : (
          <IssueTab
            tenant={tenant} profile={profile} employees={employees} selectedOutletId={selectedOutletId}
            letterhead={letterhead} companyName={companyName}
            templateFor={templateFor} subjectFor={subjectFor}
            onIssued={() => setTab('issued')}
          />
        )}
      </div>
    </>
  );
}

// ── Issue ────────────────────────────────────────────────────────────────────
const STEPS = ['Letter & employees', 'Details', 'Preview & send'];

function IssueTab({ tenant, profile, employees, selectedOutletId, letterhead, companyName, templateFor, subjectFor, onIssued }) {
  const raniwala = isRaniwalaTenant(tenant);
  const [lastFrom, lastTo] = lastMonthRange();
  const today = todayStr();

  const [step, setStep] = useState(0);
  const [type, setType] = useState('pip');
  const [selected, setSelected] = useState(() => new Set());
  const [search, setSearch] = useState('');
  const [dept, setDept] = useState('');

  const savedSignatory = (() => {
    try { return JSON.parse(localStorage.getItem(signatoryKey(tenant.id)) || '{}'); } catch { return {}; }
  })();
  const [common, setCommon] = useState({
    letter_date: today,
    signatory_name: savedSignatory.name || '',
    signatory_designation: savedSignatory.designation || '',
    pip_start: today,
    pip_duration_days: 30,
    period_from: lastFrom,
    period_to: lastTo,
    reply_by: addDays(today, 3),
  });
  const [own, setOwn] = useState({});
  const [allConcerns, setAllConcerns] = useState('');
  const [overrides, setOverrides] = useState({});
  const [previewId, setPreviewId] = useState(null);
  const [editingLetter, setEditingLetter] = useState(false);
  const [fetchingAtt, setFetchingAtt] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [emailProgress, setEmailProgress] = useState(null); // [done, total] while PDFs are made and emailed
  const [kpiPeriod, setKpiPeriod] = useState(() => lastFrom.slice(0, 7));
  const [kpi, setKpi] = useState({ loading: false, rows: [], error: null, period: null });

  const byId = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const managerOf = useCallback((e) => byId.get(e.manager_id || e.hod_id) || null, [byId]);
  const managerName = useCallback((e) => {
    const m = managerOf(e);
    return m ? fullName(m) : '';
  }, [managerOf]);
  /** The reporting manager the email is cc'd to (or sent to, when the employee has no email). */
  const ccOf = useCallback((e) => {
    const m = managerOf(e);
    return m && isRealEmail(m.email) && String(m.email).toLowerCase() !== String(isRealEmail(e.email) ? e.email : '').toLowerCase() ? m : null;
  }, [managerOf]);

  // Who HR can write to: active staff, this outlet, not HR's own logins.
  const candidates = useMemo(() => employees.filter((e) => e.id !== profile.id
    && !(raniwala && isRaniwalaNonPayrollLogin(e))
    && (!selectedOutletId || !e.outlet_id || e.outlet_id === selectedOutletId)), [employees, profile.id, raniwala, selectedOutletId]);
  const departments = useMemo(() => [...new Set(candidates.map((e) => e.department).filter(Boolean))].sort(), [candidates]);
  const visible = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return candidates.filter((e) => (!dept || e.department === dept)
      && words.every((w) => [fullName(e), e.employee_id, e.essl_employee_code, e.designation, e.department]
        .some((v) => String(v || '').toLowerCase().includes(w))));
  }, [candidates, search, dept]);
  const chosen = useMemo(() => candidates.filter((e) => selected.has(e.id)), [candidates, selected]);

  const toggle = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAllVisible = () => setSelected((s) => {
    const n = new Set(s);
    const allOn = visible.every((e) => n.has(e.id));
    visible.forEach((e) => (allOn ? n.delete(e.id) : n.add(e.id)));
    return n;
  });

  const setOwnField = (id, key, value) => setOwn((o) => ({ ...o, [id]: { ...o[id], [key]: value } }));
  const setC = (key, value) => setCommon((c) => ({ ...c, [key]: value }));

  // Warning letters: counts from attendance for the period (HR can change them).
  const fetchAttendance = useCallback(async () => {
    if (!common.period_from || !common.period_to || !chosen.length) return;
    setFetchingAtt(true);
    const { data, error } = await fetchTenantAttendanceInRange(tenant.id, common.period_from, common.period_to);
    setFetchingAtt(false);
    if (error) { showToast('Could not read attendance: ' + error.message, 'error'); return; }
    const rowsBy = new Map();
    for (const r of data) { if (!rowsBy.has(r.profile_id)) rowsBy.set(r.profile_id, []); rowsBy.get(r.profile_id).push(r); }
    setOwn((o) => {
      const next = { ...o };
      for (const e of chosen) {
        const s = summarizeAttendance(rowsBy.get(e.id) || [], common.period_from, common.period_to);
        next[e.id] = { ...next[e.id], absent: s.absent, late: s.late, mispunch: s.mispunch, halfDay: s.halfDay, detailsHtml: attendanceDetailsHtml(s) };
      }
      return next;
    });
  }, [tenant.id, common.period_from, common.period_to, chosen]);

  // PIP: each chosen employee's own KPIs for a month, so HR can see where
  // the concern is and add a KPI to the letter's areas of improvement.
  const chosenKey = chosen.map((e) => e.id).join(',');
  useEffect(() => {
    if (step !== 1 || type !== 'pip' || !chosenKey || !kpiPeriod) return undefined;
    let cancelled = false;
    setKpi((k) => ({ ...k, loading: true, error: null }));
    api('/pms/kpi-register', { query: { period: kpiPeriod, scope: 'all' } })
      .then((res) => {
        if (cancelled) return;
        const ids = new Set(chosenKey.split(','));
        const rows = (res?.rows || []).filter((r) => r.due && r.kpi.level === 'individual' && ids.has(r.kpi.owner?.employeeId));
        setKpi({ loading: false, rows, error: null, period: kpiPeriod });
      })
      .catch((err) => {
        if (cancelled) return;
        const off = err instanceof ApiError && err.code === 'FEATURE_DISABLED';
        setKpi({ loading: false, rows: [], error: off ? 'KPIs (Performance) are switched off for this company.' : (err?.message || 'Could not load KPIs'), period: kpiPeriod });
      });
    return () => { cancelled = true; };
  }, [step, type, chosenKey, kpiPeriod]);

  const kpisBy = useMemo(() => {
    const m = new Map();
    for (const r of kpi.rows) {
      const id = r.kpi.owner.employeeId;
      if (!m.has(id)) m.set(id, []);
      m.get(id).push(r);
    }
    // Worst first: below-target KPIs on top, then ones with no result.
    for (const list of m.values()) list.sort((a, b) => (a.achievement ?? 1e9) - (b.achievement ?? 1e9));
    return m;
  }, [kpi.rows]);

  const addConcern = (empId, line) => setOwn((o) => {
    const cur = o[empId]?.concerns || '';
    if (concernLinesOf(cur).includes(line)) return o;
    return { ...o, [empId]: { ...o[empId], concerns: cur.trim() ? `${cur.replace(/\s+$/, '')}\n${line}` : line } };
  });

  const fieldsFor = useCallback((e) => buildLetterFields({
    type, emp: e, managerName: managerName(e), companyName, common, own: own[e.id] || {},
  }), [type, managerName, companyName, common, own]);

  const letterFor = useCallback((e) => overrides[e.id] ?? renderLetter(templateFor(type), fieldsFor(e)), [overrides, templateFor, type, fieldsFor]);

  const goDetails = () => {
    if (!chosen.length) return showToast('Select at least one employee', 'error');
    setStep(1);
    if (type === 'attendance_warning' && chosen.some((e) => own[e.id]?.absent == null)) fetchAttendance();
  };

  const goPreview = () => {
    const errs = validateBatch({ type, common, employees: chosen, own });
    if (errs.length) return showToast(errs[0], 'error');
    try { localStorage.setItem(signatoryKey(tenant.id), JSON.stringify({ name: common.signatory_name, designation: common.signatory_designation })); } catch { /* private mode */ }
    setPreviewId((id) => (chosen.some((e) => e.id === id) ? id : chosen[0]?.id));
    setEditingLetter(false);
    setStep(2);
  };

  const applyConcernsToAll = () => {
    if (!allConcerns.trim()) return showToast('Type the concerns first', 'error');
    setOwn((o) => {
      const next = { ...o };
      chosen.forEach((e) => { next[e.id] = { ...next[e.id], concerns: allConcerns }; });
      return next;
    });
    showToast(`Concerns copied to ${chosen.length} employee${chosen.length === 1 ? '' : 's'}`, 'success');
  };

  const send = async () => {
    setSending(true);
    try {
      const days = Number(common.pip_duration_days) || 30;
      const letters = chosen.map((e) => {
        const f = fieldsFor(e);
        const { performance_concerns: _pc, attendance_details: _ad, ...plainFields } = f;
        return {
          emp: { ...e, email: isRealEmail(e.email) ? e.email : null },
          fields: f,
          plainFields,
          bodyHtml: sanitizeLetterHtml(letterFor(e)),
          concerns: own[e.id]?.concerns || '',
          managerId: e.manager_id || e.hod_id || null,
          pipEnd: type === 'pip' ? pipEndDate(common.pip_start, days) : null,
        };
      });
      const res = await issueLetters({
        tenantId: tenant.id, issuedBy: profile.id, letterType: type, subject: subjectFor(type),
        letterhead, common, letters,
        onEmailProgress: (done, total) => setEmailProgress([done, total]),
      });
      if (res.error) {
        showToast('Letters were not issued: ' + res.error.message + (res.pipErrors.length ? ' — ' + res.pipErrors.join('; ') : ''), 'error');
        return;
      }
      const n = res.letters.length;
      showToast(`${n} letter${n === 1 ? '' : 's'} issued — sent to the employee's CrewCore app`, 'success');
      if (res.emailResult?.error) showToast('Email not sent: ' + res.emailResult.error + ' (resend from Issued Letters)', 'error');
      else {
        const rs = res.emailResult.results;
        const sent = rs.filter((r) => r.status === 'sent').length;
        const failed = rs.filter((r) => r.status === 'failed').length;
        const cced = rs.filter((r) => r.cc && r.status !== 'failed').length;
        if (sent) showToast(`${sent} emailed with the PDF attached${cced ? ` — ${cced} reporting manager${cced === 1 ? '' : 's'} in copy` : ''}`, 'success');
        else if (cced) showToast(`${cced} reporting manager${cced === 1 ? '' : 's'} emailed a copy`, 'success');
        if (failed) showToast(`${failed} email${failed === 1 ? '' : 's'} failed — see Issued Letters`, 'error');
        if (res.emailResult.partialError) showToast('Some emails were not sent: ' + res.emailResult.partialError + ' (resend from Issued Letters)', 'error');
        if (res.emailResult.pdfErrors) showToast(`${res.emailResult.pdfErrors} PDF${res.emailResult.pdfErrors === 1 ? '' : 's'} could not be made — emailed without the attachment`, 'error');
      }
      if (res.pipErrors.length) showToast('Not issued — the PIP could not be started for: ' + res.pipErrors.join('; ') + '. Issue their letters again.', 'error');
      setConfirmOpen(false);
      setSelected(new Set());
      setOwn({});
      setOverrides({});
      setStep(0);
      onIssued();
    } finally {
      setSending(false);
      setEmailProgress(null);
    }
  };

  const preview = chosen.find((e) => e.id === previewId) || chosen[0];
  const withEmail = chosen.filter((e) => isRealEmail(e.email)).length;
  const withCc = chosen.filter((e) => ccOf(e)).length;
  const meta = LETTER_TYPES[type];

  return (
    <>
      {/* Stepper */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {STEPS.map((label, i) => (
          <div key={label} className={`badge ${i === step ? 'badge-info' : i < step ? 'badge-success' : 'badge-secondary'}`} style={{ padding: '6px 12px', fontSize: 13 }}>
            {i < step ? <i className="fas fa-check" /> : `${i + 1}.`} {label}
          </div>
        ))}
      </div>

      {step === 0 && (
        <div className="card" style={{ padding: 20 }}>
          <div className="form-group">
            <label className="form-label">Letter</label>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {LETTER_TYPE_KEYS.map((k) => (
                <button key={k} type="button" className={`btn ${type === k ? 'btn-primary' : 'btn-outline'}`}
                  onClick={() => { setType(k); setOverrides({}); }}>
                  <i className={`fas ${k === 'pip' ? 'fa-chart-line' : 'fa-user-clock'}`} /> {LETTER_TYPES[k].label}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-bar" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input className="form-input" style={{ maxWidth: 280 }} placeholder="Search name, ID, designation…" value={search} onChange={(e) => setSearch(e.target.value)} />
            <select className="form-select" style={{ maxWidth: 220 }} value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">All departments</option>
              {departments.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <span style={{ marginLeft: 'auto', fontSize: 13, color: 'var(--text-muted)' }}>{selected.size} selected</span>
          </div>

          <div className="table-container" style={{ maxHeight: 460, overflow: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 36 }}>
                    <input type="checkbox" checked={visible.length > 0 && visible.every((e) => selected.has(e.id))} onChange={toggleAllVisible} />
                  </th>
                  <th>Employee</th><th>ID</th><th>Designation</th><th>Department</th><th>Reporting Manager</th><th>Email</th>
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 ? (
                  <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>No employees match</td></tr>
                ) : visible.map((e) => (
                  <tr key={e.id} onClick={() => toggle(e.id)} style={{ cursor: 'pointer' }}>
                    <td><input type="checkbox" checked={selected.has(e.id)} onChange={() => toggle(e.id)} onClick={(ev) => ev.stopPropagation()} /></td>
                    <td><strong>{fullName(e)}</strong>{e.outlet_location ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{e.outlet_location}</div> : null}</td>
                    <td>{e.employee_id || e.essl_employee_code || '—'}</td>
                    <td>{e.designation || '—'}</td>
                    <td>{e.department || '—'}</td>
                    <td>{managerName(e) || '—'}</td>
                    <td>{isRealEmail(e.email)
                      ? <span title={e.email}><i className="fas fa-envelope" style={{ color: 'var(--success)' }} /></span>
                      : <span title="No email address — the letter goes to the app only" style={{ color: 'var(--text-muted)', fontSize: 12 }}>App only</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
            <button className="btn btn-primary" onClick={goDetails} disabled={!selected.size}>
              Next: details <i className="fas fa-arrow-right" />
            </button>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="card" style={{ padding: 20 }}>
          <h3 style={{ marginTop: 0 }}>{meta.label} — {chosen.length} employee{chosen.length === 1 ? '' : 's'}</h3>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Letter date</label>
              <input className="form-input" type="date" value={common.letter_date} onChange={(e) => setC('letter_date', e.target.value)} />
            </div>
            <div className="form-group">
              <label className="form-label">Signatory name</label>
              <input className="form-input" value={common.signatory_name} placeholder="Authorised signatory" onChange={(e) => setC('signatory_name', e.target.value)} />
            </div>
            <div className="form-group">
              <label className="form-label">Signatory designation</label>
              <input className="form-input" value={common.signatory_designation} placeholder="e.g. HR Manager" onChange={(e) => setC('signatory_designation', e.target.value)} />
            </div>
          </div>

          {type === 'pip' ? (
            <>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">PIP start date</label>
                  <input className="form-input" type="date" value={common.pip_start} onChange={(e) => setC('pip_start', e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label">Duration (days)</label>
                  <input className="form-input" type="number" min={1} max={365} value={common.pip_duration_days} onChange={(e) => setC('pip_duration_days', e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label">PIP end date</label>
                  <input className="form-input" value={fmtLetterDate(pipEndDate(common.pip_start, Number(common.pip_duration_days))) || '—'} readOnly disabled />
                </div>
              </div>
              <div className="card" style={{ padding: 12, background: 'var(--bg-secondary)', marginBottom: 12 }}>
                <label className="form-label">Same concerns for everyone (optional)</label>
                <textarea className="form-input" rows={3} placeholder="One concern per line" value={allConcerns} onChange={(e) => setAllConcerns(e.target.value)} />
                <button className="btn btn-outline btn-sm" style={{ marginTop: 6 }} onClick={applyConcernsToAll}><i className="fas fa-copy" /> Copy to all {chosen.length}</button>
              </div>
              <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 8px' }}>
                Areas of improvement for each employee — one per line. They print as the list under “1. Areas of Improvement Identified” and become the PIP's goals.
                Each employee's KPIs for the month are shown with their result — press <strong>Add</strong> to put a KPI in the letter.
              </p>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                <label className="form-label" style={{ margin: 0 }}>KPIs for</label>
                <input className="form-input" type="month" style={{ maxWidth: 180 }} value={kpiPeriod} onChange={(e) => e.target.value && setKpiPeriod(e.target.value)} />
                {kpi.loading && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}><i className="fas fa-spinner fa-spin" /> Loading KPIs…</span>}
                {kpi.error && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{kpi.error}</span>}
              </div>
              {chosen.map((e) => (
                <div key={e.id} className="form-group" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <label className="form-label">{fullName(e)} <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>· {e.designation || 'No designation'}</span></label>
                  {!kpi.error && !kpi.loading && kpi.period === kpiPeriod && (
                    <EmployeeKpis rows={kpisBy.get(e.id) || []} period={kpiPeriod} concerns={own[e.id]?.concerns || ''}
                      onAdd={(line) => addConcern(e.id, line)} />
                  )}
                  <textarea className="form-input" rows={3} placeholder={'e.g. Sales target not met for 3 months\nLate submission of daily reports'}
                    value={own[e.id]?.concerns || ''} onChange={(ev) => setOwnField(e.id, 'concerns', ev.target.value)} />
                </div>
              ))}
            </>
          ) : (
            <>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Attendance from</label>
                  <input className="form-input" type="date" value={common.period_from} onChange={(e) => setC('period_from', e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label">Attendance to</label>
                  <input className="form-input" type="date" value={common.period_to} onChange={(e) => setC('period_to', e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label">Reply by</label>
                  <input className="form-input" type="date" value={common.reply_by} onChange={(e) => setC('reply_by', e.target.value)} />
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                <button className="btn btn-outline btn-sm" onClick={fetchAttendance} disabled={fetchingAtt}>
                  <i className={`fas ${fetchingAtt ? 'fa-spinner fa-spin' : 'fa-rotate'}`} /> Fill from attendance
                </button>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Counts days marked Absent, Late, Mispunch and Half Day in the period. Change any number before previewing.</span>
              </div>
              <div className="table-container">
                <table className="table">
                  <thead><tr><th>Employee</th><th>Absent</th><th>Late</th><th>Mispunch</th><th>Half Day</th></tr></thead>
                  <tbody>
                    {chosen.map((e) => (
                      <tr key={e.id}>
                        <td><strong>{fullName(e)}</strong><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{e.designation || ''}</div></td>
                        {['absent', 'late', 'mispunch', 'halfDay'].map((k) => (
                          <td key={k} style={{ width: 110 }}>
                            <input className="form-input" type="number" min={0} step="0.5" style={{ width: 90 }}
                              value={own[e.id]?.[k] ?? ''} onChange={(ev) => setOwnField(e.id, k, ev.target.value)} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 16 }}>
            <button className="btn btn-outline" onClick={() => setStep(0)}><i className="fas fa-arrow-left" /> Back</button>
            <button className="btn btn-primary" onClick={goPreview}>Next: preview <i className="fas fa-arrow-right" /></button>
          </div>
        </div>
      )}

      {step === 2 && preview && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 260px) 1fr', gap: 16, alignItems: 'start' }}>
          <div className="card" style={{ padding: 12, position: 'sticky', top: 12 }}>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>{chosen.length} letter{chosen.length === 1 ? '' : 's'} — click to preview</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 480, overflow: 'auto' }}>
              {chosen.map((e) => (
                <button key={e.id} type="button" className={`btn btn-sm ${e.id === preview.id ? 'btn-primary' : 'btn-outline'}`}
                  style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                  onClick={() => { setPreviewId(e.id); setEditingLetter(false); }}>
                  {fullName(e)}
                  {overrides[e.id] != null && <i className="fas fa-pen" title="Edited by hand" style={{ marginLeft: 'auto', fontSize: 11 }} />}
                </button>
              ))}
            </div>
            <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: '12px 0' }} />
            <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              <div><i className="fas fa-mobile-screen" /> CrewCore app: all {chosen.length}</div>
              <div><i className="fas fa-envelope" /> Email: {withEmail} of {chosen.length}, with the letter as a PDF</div>
              <div><i className="fas fa-user-tie" /> Reporting manager in copy: {withCc} of {chosen.length}</div>
              <div style={{ marginTop: 4 }}>Subject: {subjectFor(type)}</div>
            </div>
            <button className="btn btn-outline" style={{ width: '100%', marginTop: 12 }} onClick={() => setStep(1)}><i className="fas fa-arrow-left" /> Back to details</button>
            <button className="btn btn-primary" style={{ width: '100%', marginTop: 8 }} onClick={() => setConfirmOpen(true)}>
              <i className="fas fa-paper-plane" /> Send {chosen.length} letter{chosen.length === 1 ? '' : 's'}
            </button>
          </div>

          <div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
              <strong>{fullName(preview)}</strong>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {isRealEmail(preview.email) ? preview.email : 'No email — app only'}
                {ccOf(preview) ? ` · ${isRealEmail(preview.email) ? 'cc' : 'copy to'} ${fullName(ccOf(preview))} (${ccOf(preview).email})` : managerName(preview) ? ` · ${managerName(preview)} has no email — not in copy` : ''}
              </span>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                {!editingLetter ? (
                  <button className="btn btn-outline btn-sm" onClick={() => setEditingLetter(true)}><i className="fas fa-pen" /> Edit this letter</button>
                ) : (
                  <button className="btn btn-primary btn-sm" onClick={() => setEditingLetter(false)}><i className="fas fa-check" /> Done editing</button>
                )}
                {overrides[preview.id] != null && (
                  <button className="btn btn-outline btn-sm" onClick={() => { setOverrides((o) => { const n = { ...o }; delete n[preview.id]; return n; }); setEditingLetter(false); }}>
                    <i className="fas fa-rotate-left" /> Undo my edits
                  </button>
                )}
                <button className="btn btn-outline btn-sm" onClick={() => printLetter({ html: letterFor(preview), letterhead, title: `${meta.short} - ${fullName(preview)}` }) || showToast('Allow pop-ups to print', 'error')}>
                  <i className="fas fa-print" /> Print / PDF
                </button>
              </div>
            </div>
            {editingLetter && <LetterToolbar />}
            {editingLetter && (
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
                Changes apply to {fullName(preview)}'s letter only. To change every letter, edit the format on the Letter Formats tab.
              </div>
            )}
            <LetterSheet
              key={preview.id}
              html={letterFor(preview)}
              letterhead={letterhead}
              editable={editingLetter}
              onChange={(html) => setOverrides((o) => ({ ...o, [preview.id]: html }))}
            />
          </div>
        </div>
      )}

      <Modal show={confirmOpen} onClose={() => !sending && setConfirmOpen(false)} title={`Send ${meta.short} letters?`} width="460px"
        footer={<>
          <button className="btn btn-outline" onClick={() => setConfirmOpen(false)} disabled={sending}>Cancel</button>
          <button className="btn btn-primary" onClick={send} disabled={sending}>
            <i className={`fas ${sending ? 'fa-spinner fa-spin' : 'fa-paper-plane'}`} /> {sending ? (emailProgress ? `Emailing ${emailProgress[0]} of ${emailProgress[1]}…` : 'Sending…') : 'Send now'}
          </button>
        </>}
      >
        <p style={{ marginTop: 0 }}>{chosen.length} employee{chosen.length === 1 ? '' : 's'} will get the {meta.label}:</p>
        <ul style={{ paddingLeft: 18, lineHeight: 1.7 }}>
          <li>In their CrewCore app (notification + My Letters)</li>
          <li>By email to {withEmail} employee{withEmail === 1 ? '' : 's'} with an email address{chosen.length - withEmail ? ` (${chosen.length - withEmail} have none — app only)` : ''}, with the letter attached as a PDF</li>
          <li>Their reporting manager in copy ({withCc} of {chosen.length} have a manager with an email address), so they can download the letter too</li>
          {type === 'pip' && <li>A PIP is started for each on Performance › PIP, with the concerns as its goals</li>}
        </ul>
        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 0 }}>A sent letter can't be changed — check the preview first.</p>
      </Modal>
    </>
  );
}

/** One employee's KPIs for the month on the PIP details step. */
function EmployeeKpis({ rows, period, concerns, onAdd }) {
  if (!rows.length) {
    return <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>No KPIs of their own for {monthLabel(period)}.</div>;
  }
  const have = new Set(concernLinesOf(concerns));
  const weak = rows.filter((r) => r.health === 'red' || r.health === 'amber' || (r.achievement == null && r.target != null));
  const weakLines = weak.map((r) => kpiConcernLine(r, period)).filter((l) => !have.has(l));
  return (
    <div className="table-container" style={{ marginBottom: 8 }}>
      <table className="table" style={{ fontSize: 13 }}>
        <thead>
          <tr>
            <th>KPI</th><th style={{ textAlign: 'right' }}>Target</th><th style={{ textAlign: 'right' }}>Actual</th>
            <th style={{ textAlign: 'right' }}>Achieved</th><th style={{ textAlign: 'right' }}>Year to date</th><th>Status</th>
            <th style={{ textAlign: 'right' }}>
              {weakLines.length > 0 && (
                <button type="button" className="btn btn-outline btn-sm" title="Add every KPI below target" onClick={() => weakLines.forEach(onAdd)}>
                  <i className="fas fa-plus" /> All below target
                </button>
              )}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const line = kpiConcernLine(r, period);
            const added = have.has(line);
            const actual = r.entry?.notApplicable ? null : r.entry?.actual ?? null;
            return (
              <tr key={r.kpi.id}>
                <td><span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{r.kpi.key}</span> {r.kpi.title}</td>
                <td style={{ textAlign: 'right' }}>{fmtNum(r.target ?? null, r.kpi.unit)}</td>
                <td style={{ textAlign: 'right' }}>{r.entry?.notApplicable ? 'N/A' : fmtNum(actual, r.kpi.unit)}</td>
                <td style={{ textAlign: 'right', fontWeight: 600, color: HEALTH_COLOR[r.health] || 'var(--text-muted)' }}>{r.achievement == null ? '—' : `${Math.round(r.achievement)}%`}</td>
                <td style={{ textAlign: 'right', color: HEALTH_COLOR[r.ytd?.achievement == null ? '' : r.ytd.achievement >= 100 ? 'green' : r.ytd.achievement >= 70 ? 'amber' : 'red'] || 'var(--text-muted)' }}>
                  {r.ytd?.achievement == null ? '—' : `${Math.round(r.ytd.achievement)}%`}
                </td>
                <td>{r.entry ? <span className="badge badge-secondary">{r.entry.status}</span> : <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Not filled</span>}</td>
                <td style={{ textAlign: 'right' }}>
                  {added
                    ? <span style={{ fontSize: 12, color: 'var(--success)' }}><i className="fas fa-check" /> Added</span>
                    : <button type="button" className="btn btn-outline btn-sm" onClick={() => onAdd(line)}><i className="fas fa-plus" /> Add</button>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ── Issued ───────────────────────────────────────────────────────────────────
function IssuedTab({ tenant }) {
  const [letters, setLetters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [viewing, setViewing] = useState(null);
  const [resending, setResending] = useState(null);
  const [downloading, setDownloading] = useState(null);

  const download = async (l) => {
    setDownloading(l.id);
    try {
      const { downloadLetterPdf } = await import('@/lib/letterPdf');
      await downloadLetterPdf({ bodyHtml: l.body_html, letterhead: l.letterhead, fileName: `${LETTER_TYPES[l.letter_type]?.short || 'Letter'} - ${fullName(l.employee)}` });
    } catch (e) {
      showToast('Could not make the PDF: ' + (e?.message || e), 'error');
    } finally {
      setDownloading(null);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await listIssuedLetters(tenant.id, { letterType: filter || undefined });
    if (error) showToast('Could not load letters: ' + error.message, 'error');
    setLetters(data);
    setLoading(false);
  }, [tenant.id, filter]);

  useEffect(() => { load(); }, [load]);

  const resend = async (l) => {
    setResending(l.id);
    const { results, error, pdfErrors } = await emailLetters([l]);
    setResending(null);
    if (error) return showToast('Email not sent: ' + error, 'error');
    const r = results[0];
    if (r?.status === 'sent') showToast('Emailed to ' + r.email + (r.cc ? `, cc ${r.cc}` : ''), 'success');
    else if (r?.cc && r.status === 'skipped') showToast('Employee has no email — copy emailed to ' + r.cc, 'success');
    else showToast(r?.error || 'Email not sent', 'error');
    if (pdfErrors) showToast('The PDF could not be made — emailed without the attachment', 'error');
    load();
  };

  const shown = letters.filter((l) => {
    const q = search.trim().toLowerCase();
    return !q || [fullName(l.employee), l.employee?.employee_id, l.employee?.department].some((v) => String(v || '').toLowerCase().includes(q));
  });

  return (
    <>
      <div className="filter-bar" style={{ gap: 8, flexWrap: 'wrap' }}>
        <select className="form-select" style={{ maxWidth: 260 }} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All letters</option>
          {LETTER_TYPE_KEYS.map((k) => <option key={k} value={k}>{LETTER_TYPES[k].label}</option>)}
        </select>
        <input className="form-input" style={{ maxWidth: 260 }} placeholder="Search employee" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn btn-outline btn-sm" style={{ marginLeft: 'auto' }} onClick={load}><i className="fas fa-rotate" /> Refresh</button>
      </div>
      {loading ? (
        <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}><div className="spinner" style={{ margin: '0 auto 16px' }} />Loading…</div>
      ) : shown.length === 0 ? (
        <div className="card" style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>No letters issued yet</div>
      ) : (
        <div className="table-container">
          <table className="table">
            <thead><tr><th>Issued</th><th>Employee</th><th>Letter</th><th>Email</th><th>Opened in app</th><th>Acknowledged</th><th /></tr></thead>
            <tbody>
              {shown.map((l) => {
                const [cls, label] = EMAIL_BADGE[l.email_status] || EMAIL_BADGE.pending;
                return (
                  <tr key={l.id}>
                    <td>{new Date(l.issued_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                    <td><strong>{fullName(l.employee)}</strong><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{[l.employee?.employee_id, l.employee?.department].filter(Boolean).join(' · ')}</div></td>
                    <td>{LETTER_TYPES[l.letter_type]?.short || l.letter_type}</td>
                    <td>
                      <span className={`badge ${cls}`} title={l.email_error || l.email_to || ''}>{label}</span>
                      {l.email_status === 'failed' && <div style={{ fontSize: 11, color: 'var(--danger)', maxWidth: 220 }}>{l.email_error}</div>}
                      {l.fields?.email_cc && l.email_status !== 'failed' && <div style={{ fontSize: 11, color: 'var(--text-muted)' }} title="Reporting manager">cc {l.fields.email_cc}</div>}
                    </td>
                    <td>{l.viewed_at ? new Date(l.viewed_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : <span style={{ color: 'var(--text-muted)' }}>Not yet</span>}</td>
                    <td>{l.acknowledged_at ? <span className="badge badge-success">{new Date(l.acknowledged_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</span> : <span style={{ color: 'var(--text-muted)' }}>Pending</span>}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn btn-outline btn-sm" title="View" onClick={() => setViewing(l)}><i className="fas fa-eye" /></button>{' '}
                      <button className="btn btn-outline btn-sm" title="Download PDF" disabled={downloading === l.id} onClick={() => download(l)}><i className={`fas ${downloading === l.id ? 'fa-spinner fa-spin' : 'fa-file-pdf'}`} /></button>{' '}
                      <button className="btn btn-outline btn-sm" title="Print" onClick={() => printLetter({ html: l.body_html, letterhead: l.letterhead, title: `${LETTER_TYPES[l.letter_type]?.short} - ${fullName(l.employee)}` }) || showToast('Allow pop-ups to print', 'error')}><i className="fas fa-print" /></button>{' '}
                      {(l.email_status !== 'skipped' || l.fields?.email_cc) && (
                        <button className="btn btn-outline btn-sm" title={l.email_status === 'pending' || l.email_status === 'failed' ? 'Send email' : 'Email again'} disabled={resending === l.id} onClick={() => resend(l)}>
                          <i className={`fas ${resending === l.id ? 'fa-spinner fa-spin' : 'fa-envelope'}`} />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal show={!!viewing} onClose={() => setViewing(null)} title={viewing ? `${LETTER_TYPES[viewing.letter_type]?.short} · ${fullName(viewing.employee)}` : ''} width="900px">
        {viewing && <LetterSheet html={viewing.body_html} letterhead={viewing.letterhead} />}
      </Modal>
    </>
  );
}

// ── Formats (templates) ──────────────────────────────────────────────────────
function TemplatesTab({ tenant, profile, templates, letterhead, companyName, onSaved }) {
  const [type, setType] = useState('pip');
  const saved = templates[type];
  const [subject, setSubject] = useState('');
  const [html, setHtml] = useState('');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(null); // { fileName, filled, notes } of the Word format just loaded
  const editorRef = useRef(null);
  const fileRef = useRef(null);
  const insertAtCaret = useCaretInsert(editorRef);

  useEffect(() => {
    setSubject(saved?.subject || letterSubject(type, companyName));
    setHtml(saved?.body_html || DEFAULT_TEMPLATES[type]);
    setImported(null);
  }, [type, saved, companyName]);

  // HR's own format from a Word file: it replaces what is on the sheet (not
  // saved until "Save format"), with its blanks turned into employee fields.
  const uploadFormat = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/\.docx$/i.test(file.name)) {
      return showToast(/\.doc$/i.test(file.name)
        ? 'Old .doc files cannot be read — open it in Word and “Save As” Word Document (.docx)'
        : 'Upload the format as a Word file (.docx). A PDF cannot be edited — make the format in Word and save it as .docx', 'error');
    }
    if (file.size > 5 * 1024 * 1024) return showToast('The file is over 5 MB — remove pictures from it and try again', 'error');
    setImporting(true);
    try {
      const { importDocxLetterFormat } = await import('@/lib/letterFormatImport');
      const res = await importDocxLetterFormat(await file.arrayBuffer(), type);
      const body = sanitizeLetterHtml(res.html);
      if (!body.replace(/<[^>]+>/g, '').trim()) throw new Error('The Word file has no text in it');
      setHtml(body);
      if (editorRef.current) editorRef.current.innerHTML = body;
      setImported({ fileName: file.name, filled: res.filled, notes: res.notes });
      showToast('Format loaded — check it, then press Save format', 'success');
    } catch (err) {
      showToast('Could not read the file: ' + (err?.message || err), 'error');
    } finally {
      setImporting(false);
    }
  };

  const currentHtml = () => sanitizeLetterHtml(editorRef.current?.innerHTML ?? html);

  const save = async () => {
    const body = currentHtml();
    const unknown = unknownPlaceholders(body, type);
    if (unknown.length) return showToast(`Unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.map((k) => `{{${k}}}`).join(', ')}`, 'error');
    if (!body.trim()) return showToast('The letter is empty', 'error');
    setSaving(true);
    const { error } = await saveLetterTemplate(tenant.id, type, { subject: subject.trim(), bodyHtml: body }, profile.id);
    setSaving(false);
    if (error) return showToast('Not saved: ' + error.message, 'error');
    showToast('Letter format saved — new letters use it', 'success');
    setImported(null);
    onSaved();
  };

  const restore = async () => {
    if (!confirm(`Go back to the original ${LETTER_TYPES[type].label} format? Your changes to it are lost.`)) return;
    if (saved) {
      const { error } = await deleteLetterTemplate(tenant.id, type);
      if (error) return showToast('Failed: ' + error.message, 'error');
      onSaved();
    }
    setHtml(DEFAULT_TEMPLATES[type]);
    setSubject(letterSubject(type, companyName));
    if (editorRef.current) editorRef.current.innerHTML = DEFAULT_TEMPLATES[type];
    setImported(null);
    showToast('Original format restored', 'success');
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 280px) 1fr', gap: 16, alignItems: 'start' }}>
      <div className="card" style={{ padding: 14, position: 'sticky', top: 12 }}>
        <label className="form-label">Format</label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {LETTER_TYPE_KEYS.map((k) => (
            <button key={k} type="button" className={`btn btn-sm ${type === k ? 'btn-primary' : 'btn-outline'}`} style={{ justifyContent: 'flex-start' }} onClick={() => setType(k)}>
              {LETTER_TYPES[k].label}
            </button>
          ))}
        </div>
        <div className="form-group" style={{ marginTop: 14 }}>
          <label className="form-label">Email subject</label>
          <input className="form-input" value={subject} onChange={(e) => setSubject(e.target.value)} />
        </div>
        <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          Text in <code>{'{{double braces}}'}</code> is filled in for each employee when you issue the letter — name, ID, designation, dates and so on. Use “Insert employee field” to add one where the cursor is.
        </p>
        <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>{saved ? `Last saved ${new Date(saved.updated_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Using the original format.'}</p>
        <button className="btn btn-primary" style={{ width: '100%' }} onClick={save} disabled={saving}>
          <i className={`fas ${saving ? 'fa-spinner fa-spin' : 'fa-save'}`} /> Save format
        </button>
        <button className="btn btn-outline" style={{ width: '100%', marginTop: 8 }} onClick={() => fileRef.current?.click()} disabled={importing}>
          <i className={`fas ${importing ? 'fa-spinner fa-spin' : 'fa-file-word'}`} /> Upload Word format (.docx)
        </button>
        <input ref={fileRef} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" style={{ display: 'none' }} onChange={uploadFormat} />
        <button className="btn btn-outline" style={{ width: '100%', marginTop: 8 }} onClick={restore}><i className="fas fa-rotate-left" /> Restore original</button>
        <p style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5, marginTop: 10 }}>
          Your own format in Word: leave blanks (<code>______</code>) or write <code>[Employee Name]</code> where the details go — they are filled in for each employee you pick when issuing the letter, and the letter is emailed to them.
        </p>
      </div>
      <div>
        {imported && (
          <div className="card" style={{ padding: 12, marginBottom: 10, borderLeft: '4px solid var(--warning, #f59e0b)', fontSize: 13, lineHeight: 1.55 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <strong><i className="fas fa-file-word" /> {imported.fileName} — not saved yet</strong>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => setImported(null)} aria-label="Hide"><i className="fas fa-times" /></button>
            </div>
            {imported.filled.length
              ? <div>Filled in for each employee: {imported.filled.join(', ')}.</div>
              : <div>No blanks were recognised — add the employee details with “Insert employee field”.</div>}
            {imported.notes.map((n) => <div key={n} style={{ color: 'var(--text-muted)' }}>• {n}</div>)}
            <div style={{ marginTop: 4 }}>Check the letter below (fields show as <code>{'{{…}}'}</code>), fix anything, then press <strong>Save format</strong>.</div>
          </div>
        )}
        <LetterToolbar fields={LETTER_FIELDS[type]} onInsertField={(k) => insertAtCaret(`{{${k}}}`)} />
        <LetterSheet key={type} html={html} letterhead={letterhead} editable editorRef={editorRef} onChange={setHtml} />
      </div>
    </div>
  );
}
