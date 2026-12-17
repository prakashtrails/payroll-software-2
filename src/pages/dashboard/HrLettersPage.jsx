import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Header from '@/components/Header';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import LetterSheet, { LetterToolbar, printLetter, useCaretInsert } from '@/components/hrLetters/LetterSheet';
import { LetterDownloadButtons, TemplateDownloadMenu } from '@/components/hrLetters/LetterDownload';
import { useAuth } from '@/context/AuthContext';
import { useOutletView } from '@/context/OutletViewContext';
import {
  listLetterEmployees, listLetterTemplates, saveLetterTemplate, deleteLetterTemplate,
  listIssuedLetters, issueLetters, emailLetters, listOpenPipsForReview, latestFirstWarnings,
} from '@/services/hrLetterService';
import { fetchTenantAttendanceInRange } from '@/services/attendanceService';
import { api, ApiError } from '@/crew/lib/api';
import { fmtNum, monthLabel } from '@/crew/lib/kpis';
import { listEmployeeKras } from '@/services/kraService';
import {
  LETTER_TYPES, LETTER_TYPE_KEYS, ISSUABLE_TYPE_KEYS, LETTER_GROUPS, REVIEW_STAGES, isWarningType, letterIcon, pipFormatHasOldParts,
  LETTER_FIELDS, defaultTemplateFor, letterheadFor, letterCompanyName,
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

/** One KPI for a month as a line of the PIP's "Areas of Improvement" (and so a PIP goal). */
function kpiMonthConcernLine(row, period) {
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

// Raniwala PIP: KRAs and KPIs are shown for a financial year (April – March,
// the performance module's default year), not a month. Other companies keep
// the month's KPIs.
const FY_START_MONTH = 4;
const fyOf = (d = new Date()) => (d.getMonth() + 1 >= FY_START_MONTH ? d.getFullYear() : d.getFullYear() - 1);
const fyLabel = (y) => `FY ${y}-${String((y + 1) % 100).padStart(2, '0')}`;
const fyRange = (y) => [`${y}-04-01`, `${y + 1}-03-31`];
/** The month the KPI register is read at for a year: its last month, or this month while the year runs. */
const fyRegisterPeriod = (y) => {
  const end = `${y + 1}-03`;
  const now = todayStr().slice(0, 7);
  return now < end ? now : end;
};
const ytdHealth = (pct) => (pct == null ? '' : pct >= 100 ? 'green' : pct >= 70 ? 'amber' : 'red');

/** One KPI-register KPI, for the year, as a line of the PIP's "Areas of Improvement" (and so a PIP goal). */
function kpiConcernLine(row, fy) {
  const k = row.kpi;
  const unit = k.unit || '';
  const y = row.ytd || {};
  const target = y.target ?? null;
  const actual = y.actual ?? null;
  if (y.achievement == null) {
    return actual == null
      ? `${k.title} (${k.key}) — no result reported in ${fyLabel(fy)}${target != null ? ` against a target of ${fmtNum(target, unit)}` : ''}`
      : `${k.title} (${k.key}) — ${fmtNum(actual, unit)} in ${fyLabel(fy)}`;
  }
  return `${k.title} (${k.key}) — ${Math.round(y.achievement)}% of target in ${fyLabel(fy)} (${fmtNum(actual, unit)} against ${fmtNum(target, unit)})`;
}

/** A KRA KPI's target / achieved: the text HR typed, else the number, with its unit. */
const kraVal = (text, value, unit) => {
  const v = String(text ?? '').trim() || (value != null ? String(value) : '');
  return v ? (unit ? `${v} ${unit}` : v) : '';
};
/** A whole KRA as a line of the PIP's areas of improvement. */
const kraConcernLine = (kra) => `${kra.title} (KRA)`;
/** One KPI under a KRA as a line of the PIP's areas of improvement. */
function kraKpiConcernLine(kra, x) {
  const t = kraVal(x.target, x.target_value, x.unit);
  const a = kraVal(x.achieved, x.current_value, x.unit);
  const parts = [t && `target ${t}`, a && `achieved ${a}`].filter(Boolean);
  return `${kra.title} — ${x.title}${parts.length ? ` (${parts.join(', ')})` : ''}`;
}
/** Is a KRA for this financial year? One with no dates is for every year. */
const kraInYear = (kra, fy) => {
  const [from, to] = fyRange(fy);
  return (!kra.period_start || kra.period_start <= to) && (!kra.period_end || kra.period_end >= from);
};

const signatoryKey = (tenantId) => `hrLetters.signatory.${tenantId}`;

export default function HrLettersPage() {
  const { tenant, profile } = useAuth();
  const { selectedOutletId } = useOutletView();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'issue';
  const setTab = (t) => setParams(t === 'issue' ? {} : { tab: t });
  // Issued Letters › a PIP's "Send review record": opens Issue Letter on the
  // PIP Review Record with that employee picked (?type=pip_review&for=<id>).
  const initialType = ISSUABLE_TYPE_KEYS.includes(params.get('type')) ? params.get('type') : null;
  const initialFor = params.get('for') || null;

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

  const templateFor = (type) => templates[type]?.body_html || defaultTemplateFor(type, letterhead);
  const subjectFor = (type) => templates[type]?.subject || letterSubject(type, companyName);

  return (
    <>
      <Header title="Warning Letters & PIP" breadcrumb="Issue Verbal / Written Warning and PIP letters, and send PIP review records to reporting managers — app + email" />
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
          <IssuedTab tenant={tenant} onReview={(empId) => setParams({ type: 'pip_review', for: empId })} />
        ) : (
          <IssueTab
            tenant={tenant} profile={profile} employees={employees} selectedOutletId={selectedOutletId}
            letterhead={letterhead} companyName={companyName}
            templateFor={templateFor} subjectFor={subjectFor}
            savedTemplates={templates} initialType={initialType} initialFor={initialFor}
            onIssued={() => setTab('issued')}
          />
        )}
      </div>
    </>
  );
}

// ── Issue ────────────────────────────────────────────────────────────────────
const STEPS = ['Letter & employees', 'Details', 'Preview & send'];

function IssueTab({ tenant, profile, employees, selectedOutletId, letterhead, companyName, templateFor, subjectFor, savedTemplates, initialType, initialFor, onIssued }) {
  const raniwala = isRaniwalaTenant(tenant);
  const [lastFrom, lastTo] = lastMonthRange();
  const today = todayStr();

  const [step, setStep] = useState(0);
  const [type, setType] = useState(initialType || 'pip');
  const [selected, setSelected] = useState(() => new Set(initialFor ? [initialFor] : []));
  const isWarning = isWarningType(type);
  const isReview = type === 'pip_review';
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
    review_stage: REVIEW_STAGES[0],
    review_by: addDays(today, 7),
  });
  const [own, setOwn] = useState({});
  const [allConcerns, setAllConcerns] = useState('');
  const [allVerbal, setAllVerbal] = useState('');
  const [overrides, setOverrides] = useState({});
  const [previewId, setPreviewId] = useState(null);
  const [editingLetter, setEditingLetter] = useState(false);
  const [fetchingAtt, setFetchingAtt] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [emailProgress, setEmailProgress] = useState(null); // [done, total] while PDFs are made and emailed
  const [kpiPeriod, setKpiPeriod] = useState(() => lastFrom.slice(0, 7)); // other companies: a month
  const [kpiYear, setKpiYear] = useState(() => fyOf()); // Raniwala: a financial year
  const kpiAt = raniwala ? `fy:${kpiYear}` : kpiPeriod;
  const [kpi, setKpi] = useState({ loading: false, rows: [], error: null, at: null });
  const [kras, setKras] = useState({ loading: false, byEmp: new Map(), error: null, key: null });
  const [openPips, setOpenPips] = useState({ loading: false, list: [], error: null });

  const byId = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const managerOf = useCallback((e) => byId.get(e.manager_id || e.hod_id) || null, [byId]);
  const managerName = useCallback((e) => {
    const m = managerOf(e);
    return m ? fullName(m) : '';
  }, [managerOf]);
  // PIP Review Record: the employees with an open PIP, and the manager each
  // review goes to — the PIP's own manager while they are active, else the
  // employee's current reporting manager.
  useEffect(() => {
    if (!isReview) return undefined;
    let cancelled = false;
    setOpenPips((o) => ({ ...o, loading: true, error: null }));
    listOpenPipsForReview(tenant.id).then(({ data, error }) => {
      if (!cancelled) setOpenPips({ loading: false, list: data, error: error?.message || null });
    });
    return () => { cancelled = true; };
  }, [isReview, tenant.id]);
  const pipOf = useMemo(() => {
    const m = new Map();
    for (const p of openPips.list) if (!m.has(p.profile_id)) m.set(p.profile_id, p); // newest first
    return m;
  }, [openPips.list]);
  const reviewerOf = useCallback((e) => byId.get(pipOf.get(e.id)?.manager_id) || managerOf(e), [byId, pipOf, managerOf]);

  /** The reporting manager the email is cc'd to (or sent to, when the employee has no email). */
  const ccOf = useCallback((e) => {
    const m = managerOf(e);
    return m && isRealEmail(m.email) && String(m.email).toLowerCase() !== String(isRealEmail(e.email) ? e.email : '').toLowerCase() ? m : null;
  }, [managerOf]);

  // Who HR can write to: active staff, this outlet, not HR's own logins.
  // A PIP Review Record is only for employees on an open PIP.
  const candidates = useMemo(() => employees.filter((e) => e.id !== profile.id
    && !(raniwala && isRaniwalaNonPayrollLogin(e))
    && (!selectedOutletId || !e.outlet_id || e.outlet_id === selectedOutletId)
    && (!isReview || pipOf.has(e.id))), [employees, profile.id, raniwala, selectedOutletId, isReview, pipOf]);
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

  // PIP: each chosen employee's own KPIs, so HR can see where the concern is
  // and add one to the letter's areas of improvement. Raniwala: the whole
  // financial year, with their KRAs (and the KPIs under each) as well.
  // Other companies: the KPIs due in one month.
  const chosenKey = chosen.map((e) => e.id).join(',');
  useEffect(() => {
    if (step !== 1 || type !== 'pip' || !chosenKey || !kpiPeriod) return undefined;
    let cancelled = false;
    const at = kpiAt;
    setKpi((k) => ({ ...k, loading: true, error: null }));
    api('/pms/kpi-register', { query: { period: raniwala ? fyRegisterPeriod(kpiYear) : kpiPeriod, scope: 'all' } })
      .then((res) => {
        if (cancelled) return;
        const ids = new Set(chosenKey.split(','));
        const rows = (res?.rows || []).filter((r) => (raniwala || r.due) && r.kpi.level === 'individual' && ids.has(r.kpi.owner?.employeeId));
        setKpi({ loading: false, rows, error: null, at });
      })
      .catch((err) => {
        if (cancelled) return;
        const off = err instanceof ApiError && err.code === 'FEATURE_DISABLED';
        // Raniwala with the KPI register off: the KRAs alone are shown, no message.
        const msg = off ? (raniwala ? null : 'KPIs (Performance) are switched off for this company.') : (err?.message || 'Could not load KPIs');
        setKpi({ loading: false, rows: [], error: msg, at });
      });
    return () => { cancelled = true; };
  }, [step, type, chosenKey, raniwala, kpiYear, kpiPeriod, kpiAt]);

  useEffect(() => {
    if (!raniwala || step !== 1 || type !== 'pip' || !chosenKey) return undefined;
    let cancelled = false;
    const ids = chosenKey.split(',');
    setKras((k) => ({ ...k, loading: true, error: null }));
    Promise.all(ids.map((id) => listEmployeeKras(tenant.id, id))).then((results) => {
      if (cancelled) return;
      const byEmp = new Map(ids.map((id, i) => [id, results[i].data || []]));
      const err = results.find((r) => r.error)?.error;
      setKras({ loading: false, byEmp, error: err ? `Could not load KRAs: ${err.message}` : null, key: chosenKey });
    });
    return () => { cancelled = true; };
  }, [raniwala, step, type, chosenKey, tenant.id]);

  const kpisBy = useMemo(() => {
    const m = new Map();
    for (const r of kpi.rows) {
      const id = r.kpi.owner.employeeId;
      if (!m.has(id)) m.set(id, []);
      m.get(id).push(r);
    }
    // Worst first (Raniwala: for the year): below-target KPIs on top, then ones with no result.
    const pct = (r) => (raniwala ? r.ytd?.achievement : r.achievement) ?? 1e9;
    for (const list of m.values()) list.sort((a, b) => pct(a) - pct(b));
    return m;
  }, [kpi.rows, raniwala]);

  const addConcern = (empId, line) => setOwn((o) => {
    const cur = o[empId]?.concerns || '';
    if (concernLinesOf(cur).includes(line)) return o;
    return { ...o, [empId]: { ...o[empId], concerns: cur.trim() ? `${cur.replace(/\s+$/, '')}\n${line}` : line } };
  });

  const fieldsFor = useCallback((e) => buildLetterFields({
    type, emp: e, managerName: isReview ? (reviewerOf(e) ? fullName(reviewerOf(e)) : '') : managerName(e),
    companyName, common, own: own[e.id] || {},
  }), [type, isReview, reviewerOf, managerName, companyName, common, own]);

  const letterFor = useCallback((e) => overrides[e.id] ?? renderLetter(templateFor(type), fieldsFor(e)), [overrides, templateFor, type, fieldsFor]);

  const goDetails = async () => {
    if (!chosen.length) return showToast('Select at least one employee', 'error');
    if (isReview) {
      // The PIP's dates and goals, and who the review goes to.
      setOwn((o) => {
        const next = { ...o };
        for (const e of chosen) {
          const pip = pipOf.get(e.id);
          const goals = (pip.pip_goals || []).map((g) => g.title).filter(Boolean);
          next[e.id] = {
            ...next[e.id],
            pip: { id: pip.id, start: pip.start_date, end: pip.end_date, letterDate: pip.letter_date },
            recipient: reviewerOf(e)?.id || null,
            concerns: next[e.id]?.pip?.id === pip.id && next[e.id]?.concerns != null
              ? next[e.id].concerns
              : (goals.length ? goals : String(pip.reason || '').split(/;\s*/).filter(Boolean)).join('\n'),
          };
        }
        return next;
      });
    }
    setStep(1);
    if (isWarning && chosen.some((e) => own[e.id]?.absent == null)) fetchAttendance();
    // Written Warning: the verbal warning date from the employee's Verbal Warning Letter.
    if (type === 'warning_final' && chosen.some((e) => own[e.id]?.verbalWarning == null)) {
      const { data, error } = await latestFirstWarnings(tenant.id, chosen.map((e) => e.id));
      if (error) showToast('Could not read earlier warning letters: ' + error.message, 'error');
      setOwn((o) => {
        const next = { ...o };
        for (const e of chosen) if (next[e.id]?.verbalWarning == null) next[e.id] = { ...next[e.id], verbalWarning: data.get(e.id) || '' };
        return next;
      });
    }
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
        // A PIP Review Record goes to the reporting manager, about the employee.
        const to = isReview ? reviewerOf(e) : e;
        return {
          emp: { ...to, email: isRealEmail(to.email) ? to.email : null },
          fields: f,
          plainFields: isReview ? { ...plainFields, about_profile_id: e.id } : plainFields,
          bodyHtml: sanitizeLetterHtml(letterFor(e)),
          concerns: own[e.id]?.concerns || '',
          managerId: e.manager_id || e.hod_id || null,
          pipEnd: type === 'pip' ? pipEndDate(common.pip_start, days) : null,
          ...(isReview ? { pipId: own[e.id]?.pip?.id || null, subject: `${subjectFor(type)} – ${fullName(e)}` } : {}),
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
      showToast(isReview
        ? `${n} PIP review record${n === 1 ? '' : 's'} sent to the reporting manager's CrewCore app`
        : `${n} letter${n === 1 ? '' : 's'} issued — sent to the employee's CrewCore app`, 'success');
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
  const withEmail = isReview
    ? chosen.filter((e) => isRealEmail(reviewerOf(e)?.email)).length
    : chosen.filter((e) => isRealEmail(e.email)).length;
  const withCc = isReview ? 0 : chosen.filter((e) => ccOf(e)).length;
  const meta = LETTER_TYPES[type];
  const oldPipFormat = type === 'pip' && pipFormatHasOldParts(savedTemplates?.pip?.body_html);
  const hasVerbalDate = type === 'warning_first' || type === 'warning_final';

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
          {LETTER_GROUPS.map((g) => (
            <div key={g.key} className="form-group">
              <label className="form-label">{g.label}</label>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {g.types.map((k) => (
                  <button key={k} type="button" className={`btn ${type === k ? 'btn-primary' : 'btn-outline'}`}
                    onClick={() => { setType(k); setOverrides({}); }}>
                    <i className={`fas ${letterIcon(k)}`} /> {LETTER_TYPES[k].label}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: '0 0 12px' }}>
            {type === 'pip' && 'Phase 1 — the PIP letter goes to the employee, with their reporting manager in copy. It has no acknowledgement or review form: the employee acknowledges it in the CrewCore app.'}
            {isReview && 'Phase 2 — the review record (review stages, final assessment, manager\'s remarks) goes to the reporting manager only, for an employee on an open PIP. The employee does not get it.'}
            {type === 'warning_first' && 'First warning — records the verbal warning given to the employee for irregular attendance. To the employee, with their reporting manager in copy.'}
            {type === 'warning_final' && 'Final warning — the written warning after the verbal one. The verbal warning date is filled in from the employee\'s Verbal Warning Letter.'}
          </p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '0 0 14px' }}>
            <TemplateDownloadMenu type={type} templateHtml={templateFor(type)} letterhead={letterhead} companyName={companyName} />
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>The {LETTER_TYPES[type].label} format on the letterhead — blank to fill in by hand, or as Word to edit.</span>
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
                  <th>Employee</th><th>ID</th><th>Designation</th><th>Department</th>
                  {isReview ? <><th>PIP period</th><th>Review goes to</th></> : <><th>Reporting Manager</th><th>Email</th></>}
                </tr>
              </thead>
              <tbody>
                {isReview && openPips.loading ? (
                  <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}><i className="fas fa-spinner fa-spin" /> Loading open PIPs…</td></tr>
                ) : isReview && openPips.error ? (
                  <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--danger)', padding: 24 }}>Could not load PIPs: {openPips.error}</td></tr>
                ) : visible.length === 0 ? (
                  <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>
                    {isReview && !candidates.length ? 'No employee is on an open PIP — issue a PIP letter first.' : 'No employees match'}
                  </td></tr>
                ) : visible.map((e) => (
                  <tr key={e.id} onClick={() => toggle(e.id)} style={{ cursor: 'pointer' }}>
                    <td><input type="checkbox" checked={selected.has(e.id)} onChange={() => toggle(e.id)} onClick={(ev) => ev.stopPropagation()} /></td>
                    <td><strong>{fullName(e)}</strong>{e.outlet_location ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{e.outlet_location}</div> : null}</td>
                    <td>{e.employee_id || e.essl_employee_code || '—'}</td>
                    <td>{e.designation || '—'}</td>
                    <td>{e.department || '—'}</td>
                    {isReview ? (
                      <>
                        <td style={{ whiteSpace: 'nowrap' }}>{fmtLetterDate(pipOf.get(e.id)?.start_date)} – {fmtLetterDate(pipOf.get(e.id)?.end_date)}</td>
                        <td>{reviewerOf(e)
                          ? <>{fullName(reviewerOf(e))}{!isRealEmail(reviewerOf(e).email) && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>No email — app only</div>}</>
                          : <span style={{ color: 'var(--danger)', fontSize: 12 }}>No reporting manager</span>}</td>
                      </>
                    ) : (
                      <>
                        <td>{managerName(e) || '—'}</td>
                        <td>{isRealEmail(e.email)
                          ? <span title={e.email}><i className="fas fa-envelope" style={{ color: 'var(--success)' }} /></span>
                          : <span title="No email address — the letter goes to the app only" style={{ color: 'var(--text-muted)', fontSize: 12 }}>App only</span>}</td>
                      </>
                    )}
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
                {raniwala
                  ? <>Each employee's KRAs and KPIs for the whole year are listed below — press <strong>Add</strong> on the KRA or KPI where the concern is to put it in the letter.</>
                  : <>Each employee's KPIs for the month are shown with their result — press <strong>Add</strong> to put a KPI in the letter.</>}
              </p>
              {raniwala ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                  <label className="form-label" style={{ margin: 0 }}>KRAs &amp; KPIs for</label>
                  <select className="form-select" style={{ maxWidth: 160 }} value={kpiYear} onChange={(e) => setKpiYear(Number(e.target.value))}>
                    {[0, 1, 2, 3].map((n) => fyOf() - n).map((y) => <option key={y} value={y}>{fyLabel(y)}</option>)}
                  </select>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>April {kpiYear} – March {kpiYear + 1}</span>
                  {(kpi.loading || kras.loading) && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}><i className="fas fa-spinner fa-spin" /> Loading KRAs and KPIs…</span>}
                  {kras.error && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{kras.error}</span>}
                  {kpi.error && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{kpi.error}</span>}
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                  <label className="form-label" style={{ margin: 0 }}>KPIs for</label>
                  <input className="form-input" type="month" style={{ maxWidth: 180 }} value={kpiPeriod} onChange={(e) => e.target.value && setKpiPeriod(e.target.value)} />
                  {kpi.loading && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}><i className="fas fa-spinner fa-spin" /> Loading KPIs…</span>}
                  {kpi.error && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{kpi.error}</span>}
                </div>
              )}
              {chosen.map((e) => (
                <div key={e.id} className="form-group" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <label className="form-label">{fullName(e)} <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>· {e.designation || 'No designation'}</span></label>
                  {raniwala
                    ? !kpi.loading && !kras.loading && kpi.at === kpiAt && kras.key === chosenKey && (
                      <EmployeeKraKpis kras={(kras.byEmp.get(e.id) || []).filter((k) => kraInYear(k, kpiYear))}
                        kpiRows={kpisBy.get(e.id) || []} fy={kpiYear} concerns={own[e.id]?.concerns || ''}
                        onAdd={(line) => addConcern(e.id, line)} />
                    )
                    : !kpi.error && !kpi.loading && kpi.at === kpiAt && (
                      <EmployeeKpis rows={kpisBy.get(e.id) || []} period={kpiPeriod} concerns={own[e.id]?.concerns || ''}
                        onAdd={(line) => addConcern(e.id, line)} />
                    )}
                  <textarea className="form-input" rows={3} placeholder={'e.g. Sales target not met for 3 months\nLate submission of daily reports'}
                    value={own[e.id]?.concerns || ''} onChange={(ev) => setOwnField(e.id, 'concerns', ev.target.value)} />
                </div>
              ))}
            </>
          ) : isReview ? (
            <>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Review stage</label>
                  <select className="form-select" value={common.review_stage} onChange={(e) => setC('review_stage', e.target.value)}>
                    {REVIEW_STAGES.map((st) => <option key={st} value={st}>{st}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">Manager returns it by</label>
                  <input className="form-input" type="date" value={common.review_by} onChange={(e) => setC('review_by', e.target.value)} />
                </div>
              </div>
              <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 8px' }}>
                The review record goes to the reporting manager shown for each employee. The areas of improvement are the PIP's goals — change them here if needed (this does not change the PIP).
              </p>
              {chosen.map((e) => (
                <div key={e.id} className="form-group" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <label className="form-label">
                    {fullName(e)}{' '}
                    <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>
                      · PIP {fmtLetterDate(own[e.id]?.pip?.start)} – {fmtLetterDate(own[e.id]?.pip?.end)}
                      {' · '}{reviewerOf(e) ? `to ${fullName(reviewerOf(e))}` : 'no reporting manager'}
                    </span>
                  </label>
                  <textarea className="form-input" rows={3} value={own[e.id]?.concerns || ''} onChange={(ev) => setOwnField(e.id, 'concerns', ev.target.value)} />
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
              {hasVerbalDate && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <label className="form-label" style={{ margin: 0 }}>Verbal warning given on — same date for all</label>
                  <input className="form-input" type="date" style={{ maxWidth: 170 }} value={allVerbal} onChange={(e) => setAllVerbal(e.target.value)} />
                  <button className="btn btn-outline btn-sm" disabled={!allVerbal}
                    onClick={() => setOwn((o) => {
                      const next = { ...o };
                      chosen.forEach((e) => { next[e.id] = { ...next[e.id], verbalWarning: allVerbal }; });
                      return next;
                    })}>
                    <i className="fas fa-copy" /> Set for all {chosen.length}
                  </button>
                </div>
              )}
              <div className="table-container">
                <table className="table">
                  <thead><tr><th>Employee</th><th>Absent</th><th>Late</th><th>Mispunch</th><th>Half Day</th>{hasVerbalDate && <th>Verbal warning given on</th>}</tr></thead>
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
                        {hasVerbalDate && (
                          <td style={{ width: 170 }}>
                            <input className="form-input" type="date" style={{ width: 150 }}
                              title={type === 'warning_final' ? 'Filled in from the employee\'s Verbal Warning Letter' : 'The day the verbal warning was given'}
                              value={own[e.id]?.verbalWarning || ''} onChange={(ev) => setOwnField(e.id, 'verbalWarning', ev.target.value)} />
                            {type === 'warning_final' && own[e.id]?.verbalWarning === '' && <div style={{ fontSize: 11, color: 'var(--warning, #f59e0b)' }}>No Verbal Warning Letter on record</div>}
                          </td>
                        )}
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
              {isReview ? (
                <>
                  <div><i className="fas fa-user-tie" /> To the reporting manager only — not the employee</div>
                  <div><i className="fas fa-mobile-screen" /> Manager's CrewCore app: all {chosen.length}</div>
                  <div><i className="fas fa-envelope" /> Email: {withEmail} of {chosen.length} managers, with the record as a PDF</div>
                  <div style={{ marginTop: 4 }}>Subject: {subjectFor(type)} – &lt;employee&gt;</div>
                </>
              ) : (
                <>
                  <div><i className="fas fa-mobile-screen" /> CrewCore app: all {chosen.length}</div>
                  <div><i className="fas fa-envelope" /> Email: {withEmail} of {chosen.length}, with the letter as a PDF</div>
                  <div><i className="fas fa-user-tie" /> Reporting manager in copy: {withCc} of {chosen.length}</div>
                  <div style={{ marginTop: 4 }}>Subject: {subjectFor(type)}</div>
                </>
              )}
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
                {isReview ? (
                  reviewerOf(preview)
                    ? `To ${fullName(reviewerOf(preview))} (reporting manager) · ${isRealEmail(reviewerOf(preview).email) ? reviewerOf(preview).email : 'no email — app only'}`
                    : 'No reporting manager — cannot be sent'
                ) : (
                  <>
                    {isRealEmail(preview.email) ? preview.email : 'No email — app only'}
                    {ccOf(preview) ? ` · ${isRealEmail(preview.email) ? 'cc' : 'copy to'} ${fullName(ccOf(preview))} (${ccOf(preview).email})` : managerName(preview) ? ` · ${managerName(preview)} has no email — not in copy` : ''}
                  </>
                )}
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
                <LetterDownloadButtons html={letterFor(preview)} letterhead={letterhead} fileName={`${meta.short} - ${fullName(preview)}`} />
                <button className="btn btn-outline btn-sm" title="Print" onClick={() => printLetter({ html: letterFor(preview), letterhead, title: `${meta.short} - ${fullName(preview)}` }) || showToast('Allow pop-ups to print', 'error')}>
                  <i className="fas fa-print" />
                </button>
              </div>
            </div>
            {oldPipFormat && (
              <div className="card" style={{ padding: 10, marginBottom: 8, borderLeft: '4px solid var(--warning, #f59e0b)', fontSize: 13 }}>
                Your saved PIP format still has the employee acknowledgement / review record at the end. The review record is now sent to the manager separately (PIP Review Record) — on Letter Formats, press <strong>Restore original</strong> for the PIP, or delete those parts and save.
              </div>
            )}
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

      <Modal show={confirmOpen} onClose={() => !sending && setConfirmOpen(false)} title={isReview ? 'Send PIP review records?' : `Send ${meta.short} letters?`} width="460px"
        footer={<>
          <button className="btn btn-outline" onClick={() => setConfirmOpen(false)} disabled={sending}>Cancel</button>
          <button className="btn btn-primary" onClick={send} disabled={sending}>
            <i className={`fas ${sending ? 'fa-spinner fa-spin' : 'fa-paper-plane'}`} /> {sending ? (emailProgress ? `Emailing ${emailProgress[0]} of ${emailProgress[1]}…` : 'Sending…') : 'Send now'}
          </button>
        </>}
      >
        {isReview ? (
          <>
            <p style={{ marginTop: 0 }}>The {common.review_stage} record for {chosen.length} employee{chosen.length === 1 ? '' : 's'} on a PIP goes to their reporting manager:</p>
            <ul style={{ paddingLeft: 18, lineHeight: 1.7 }}>
              <li>In the manager's CrewCore app (notification + My Letters)</li>
              <li>By email to {withEmail} manager{withEmail === 1 ? '' : 's'} with an email address{chosen.length - withEmail ? ` (${chosen.length - withEmail} have none — app only)` : ''}, with the record attached as a PDF</li>
              <li>The employee does not get it</li>
            </ul>
          </>
        ) : (
          <>
            <p style={{ marginTop: 0 }}>{chosen.length} employee{chosen.length === 1 ? '' : 's'} will get the {meta.label}:</p>
            <ul style={{ paddingLeft: 18, lineHeight: 1.7 }}>
              <li>In their CrewCore app (notification + My Letters)</li>
              <li>By email to {withEmail} employee{withEmail === 1 ? '' : 's'} with an email address{chosen.length - withEmail ? ` (${chosen.length - withEmail} have none — app only)` : ''}, with the letter attached as a PDF</li>
              <li>Their reporting manager in copy ({withCc} of {chosen.length} have a manager with an email address), so they can download the letter too</li>
              {type === 'pip' && <li>A PIP is started for each on Performance › PIP, with the concerns as its goals. Send the review record to the manager later as the PIP Review Record.</li>}
            </ul>
          </>
        )}
        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 0 }}>A sent letter can't be changed — check the preview first.</p>
      </Modal>
    </>
  );
}

/** One employee's KPIs for the month on the PIP details step (every company but Raniwala). */
function EmployeeKpis({ rows, period, concerns, onAdd }) {
  if (!rows.length) {
    return <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>No KPIs of their own for {monthLabel(period)}.</div>;
  }
  const have = new Set(concernLinesOf(concerns));
  const weak = rows.filter((r) => r.health === 'red' || r.health === 'amber' || (r.achievement == null && r.target != null));
  const weakLines = weak.map((r) => kpiMonthConcernLine(r, period)).filter((l) => !have.has(l));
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
            const line = kpiMonthConcernLine(r, period);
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

/** Raniwala: one employee's KRAs (with the KPIs under each) and KPI-register KPIs for a year, on the PIP details step. */
function EmployeeKraKpis({ kras, kpiRows, fy, concerns, onAdd }) {
  if (!kras.length && !kpiRows.length) {
    return <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>No KRAs or KPIs set for them in {fyLabel(fy)}.</div>;
  }
  const have = new Set(concernLinesOf(concerns));
  const addCell = (line) => (have.has(line)
    ? <span style={{ fontSize: 12, color: 'var(--success)' }}><i className="fas fa-check" /> Added</span>
    : <button type="button" className="btn btn-outline btn-sm" onClick={() => onAdd(line)}><i className="fas fa-plus" /> Add</button>);
  const weakLines = kpiRows
    .filter((r) => r.ytd?.achievement != null ? r.ytd.achievement < 100 : r.ytd?.target != null)
    .map((r) => kpiConcernLine(r, fy))
    .filter((l) => !have.has(l));
  return (
    <>
      {kras.length > 0 && (
        <div className="table-container" style={{ marginBottom: 8 }}>
          <table className="table" style={{ fontSize: 13 }}>
            <thead>
              <tr><th>KRA / KPI</th><th>Target</th><th>Achieved</th><th style={{ width: 90 }} /></tr>
            </thead>
            <tbody>
              {kras.map((k) => {
                const kpis = k.kra_kpis || [];
                return [
                  <tr key={k.id} style={{ background: 'var(--bg-secondary)' }}>
                    <td colSpan={2} style={{ fontWeight: 600 }}>
                      {k.title}
                      {Number(k.weight) > 0 && <span className="badge badge-secondary" style={{ marginLeft: 6 }}>{Number(k.weight)}%</span>}
                      {k.status && k.status !== 'Active' && <span className="badge badge-secondary" style={{ marginLeft: 6 }}>{k.status}</span>}
                      {k.description && <div style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'pre-wrap' }}>{k.description}</div>}
                    </td>
                    <td style={{ color: 'var(--text-muted)' }}>{Number(k.progress_percent) > 0 ? `${Math.round(Number(k.progress_percent))}% progress` : ''}</td>
                    <td style={{ textAlign: 'right' }}>{addCell(kraConcernLine(k))}</td>
                  </tr>,
                  ...(kpis.length ? kpis.map((x) => (
                    <tr key={x.id}>
                      <td style={{ paddingLeft: 24 }}>{x.title}</td>
                      <td>{kraVal(x.target, x.target_value, x.unit) || '—'}</td>
                      <td>{kraVal(x.achieved, x.current_value, x.unit) || '—'}</td>
                      <td style={{ textAlign: 'right' }}>{addCell(kraKpiConcernLine(k, x))}</td>
                    </tr>
                  )) : [
                    <tr key={`${k.id}-none`}><td colSpan={4} style={{ paddingLeft: 24, fontSize: 12, color: 'var(--text-muted)' }}>No KPIs under this KRA.</td></tr>,
                  ]),
                ];
              })}
            </tbody>
          </table>
        </div>
      )}
      {kpiRows.length > 0 && (
        <div className="table-container" style={{ marginBottom: 8 }}>
          <table className="table" style={{ fontSize: 13 }}>
            <thead>
              <tr>
                <th>KPI ({fyLabel(fy)})</th><th style={{ textAlign: 'right' }}>Target</th><th style={{ textAlign: 'right' }}>Actual</th>
                <th style={{ textAlign: 'right' }}>Achieved</th>
                <th style={{ textAlign: 'right' }}>
                  {weakLines.length > 0 && (
                    <button type="button" className="btn btn-outline btn-sm" title="Add every KPI below target for the year" onClick={() => weakLines.forEach(onAdd)}>
                      <i className="fas fa-plus" /> All below target
                    </button>
                  )}
                </th>
              </tr>
            </thead>
            <tbody>
              {kpiRows.map((r) => {
                const y = r.ytd || {};
                return (
                  <tr key={r.kpi.id}>
                    <td><span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{r.kpi.key}</span> {r.kpi.title}{r.kpi.kra ? <span style={{ color: 'var(--text-muted)', fontSize: 11 }}> · {r.kpi.kra}</span> : null}</td>
                    <td style={{ textAlign: 'right' }}>{fmtNum(y.target ?? null, r.kpi.unit)}</td>
                    <td style={{ textAlign: 'right' }}>{fmtNum(y.actual ?? null, r.kpi.unit)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 600, color: HEALTH_COLOR[ytdHealth(y.achievement)] || 'var(--text-muted)' }}>{y.achievement == null ? '—' : `${Math.round(y.achievement)}%`}</td>
                    <td style={{ textAlign: 'right' }}>{addCell(kpiConcernLine(r, fy))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// ── Issued ───────────────────────────────────────────────────────────────────
/** Who a letter is about (a PIP Review Record belongs to the manager it was sent to). */
const letterAbout = (l) => (LETTER_TYPES[l.letter_type]?.toManager ? l.fields?.employee_name || '—' : fullName(l.employee));

function IssuedTab({ tenant, onReview }) {
  const [letters, setLetters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [viewing, setViewing] = useState(null);
  const [resending, setResending] = useState(null);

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
    else if (r?.status === 'skipped') showToast(r.error || 'No email address', 'error');
    else showToast(r?.error || 'Email not sent', 'error');
    if (pdfErrors) showToast('The PDF could not be made — emailed without the attachment', 'error');
    load();
  };

  const shown = letters.filter((l) => {
    const q = search.trim().toLowerCase();
    return !q || [fullName(l.employee), l.fields?.employee_name, l.employee?.employee_id, l.employee?.department].some((v) => String(v || '').toLowerCase().includes(q));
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
                    {LETTER_TYPES[l.letter_type]?.toManager ? (
                      <td><strong>{letterAbout(l)}</strong><div style={{ fontSize: 12, color: 'var(--text-muted)' }}><i className="fas fa-arrow-right" /> {fullName(l.employee)} (reporting manager){l.fields?.review_stage ? ` · ${l.fields.review_stage}` : ''}</div></td>
                    ) : (
                      <td><strong>{fullName(l.employee)}</strong><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{[l.employee?.employee_id, l.employee?.department].filter(Boolean).join(' · ')}</div></td>
                    )}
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
                      <LetterDownloadButtons compact html={l.body_html} letterhead={l.letterhead} fileName={`${LETTER_TYPES[l.letter_type]?.short || 'Letter'} - ${letterAbout(l)}`} />{' '}
                      <button className="btn btn-outline btn-sm" title="Print" onClick={() => printLetter({ html: l.body_html, letterhead: l.letterhead, title: `${LETTER_TYPES[l.letter_type]?.short} - ${letterAbout(l)}` }) || showToast('Allow pop-ups to print', 'error')}><i className="fas fa-print" /></button>{' '}
                      {l.letter_type === 'pip' && (
                        <><button className="btn btn-outline btn-sm" title="Send the PIP Review Record to the reporting manager" onClick={() => onReview(l.profile_id)}><i className="fas fa-clipboard-check" /></button>{' '}</>
                      )}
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

      <Modal show={!!viewing} onClose={() => setViewing(null)} title={viewing ? `${LETTER_TYPES[viewing.letter_type]?.short} · ${letterAbout(viewing)}` : ''} width="900px"
        footer={viewing && <LetterDownloadButtons html={viewing.body_html} letterhead={viewing.letterhead} fileName={`${LETTER_TYPES[viewing.letter_type]?.short || 'Letter'} - ${letterAbout(viewing)}`} />}>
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
    setHtml(saved?.body_html || defaultTemplateFor(type, letterhead));
    setImported(null);
  }, [type, saved, companyName, letterhead]);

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
    setHtml(defaultTemplateFor(type, letterhead));
    setSubject(letterSubject(type, companyName));
    if (editorRef.current) editorRef.current.innerHTML = defaultTemplateFor(type, letterhead);
    setImported(null);
    showToast('Original format restored', 'success');
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 280px) 1fr', gap: 16, alignItems: 'start' }}>
      <div className="card" style={{ padding: 14, position: 'sticky', top: 12 }}>
        <label className="form-label">Format</label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {ISSUABLE_TYPE_KEYS.map((k) => (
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
        <TemplateDownloadMenu type={type} templateHtml={html} letterhead={letterhead} companyName={companyName} style={{ width: '100%', marginTop: 8 }} />
        <p style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5, marginTop: 10 }}>
          Your own format in Word: leave blanks (<code>______</code>) or write <code>[Employee Name]</code> where the details go — they are filled in for each employee you pick when issuing the letter, and the letter is emailed to them.
        </p>
      </div>
      <div>
        {type === 'pip' && pipFormatHasOldParts(saved?.body_html) && (
          <div className="card" style={{ padding: 12, marginBottom: 10, borderLeft: '4px solid var(--warning, #f59e0b)', fontSize: 13, lineHeight: 1.55 }}>
            This saved PIP format still ends with the employee acknowledgement and the review record. The PIP letter now goes without them — the review record is sent to the reporting manager as the <strong>PIP Review Record</strong>. Press <strong>Restore original</strong>, or delete those parts and save.
          </div>
        )}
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
