import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Modal from '@/components/Modal';
import './SalarySheetReview.css';
import { showToast } from '@/components/Toast';
import { fmt, monthLabel } from '@/lib/helpers';
import { fetchPayroll } from '@/services/payrollService';
import { reviewAnomalies, anomalyCounts, worstLevel, ANOMALY_TYPES, prevSlipInfo } from '@/lib/salarySheetReview';
import { RANIWALA_RULES, parseBreakdown } from '@/lib/raniwalaPayroll';
import { checkerHighlights, figuresIdOfLines, bankPayout, bankItem, attendanceCorrections } from '@/lib/checkerPack';
import { fetchAttendanceCorrections } from '@/services/attendanceService';
import { fetchCheckerSignoffs, saveCheckerSignoff, subscribeCheckerSignoffs } from '@/services/checkerSignoffService';
import CheckerCheckPanel, { isChecked, signoffDrift } from './CheckerCheckPanel';
import {
  FILTER_GROUPS, CHECK_VIEWS, filterLabel, toggleQuickFilter, quickFilterMatches, numericColumns, applySheetFilters,
  parseColumnFilter,
} from '@/lib/salarySheetFilters';

const muted = { color: 'var(--text-muted)' };
const small = { fontSize: 11, ...muted };

// Cell colours by level. Translucent, so they read on the light and dark themes.
const LEVEL_BG = { error: 'rgba(239, 68, 68, 0.18)', warn: 'rgba(245, 158, 11, 0.22)', info: 'rgba(59, 130, 246, 0.12)' };
const LEVEL_FG = { error: 'var(--danger)', warn: 'var(--warning)', info: 'var(--primary)' };
const LEVEL_ICON = { error: 'fa-times-circle', warn: 'fa-exclamation-triangle', info: 'fa-info-circle' };
// The checker panel's items, by how much they matter.
const TONE = {
  bad: { color: 'var(--danger)', icon: 'fa-times-circle', label: 'Error' },
  warn: { color: 'var(--warning)', icon: 'fa-exclamation-triangle', label: 'Warning' },
  info: { color: 'var(--primary)', icon: 'fa-info-circle', label: 'Note' },
  ok: { color: 'var(--success)', icon: 'fa-check-circle', label: 'OK' },
};
// Names on a checker card; the rest are one click away (the card opens them all).
const NAMES_SHOWN = 3;
// What a checker card's count is of.
const countUnit = (id, n) => (id === 'corrections' ? 'to look at' : n === 1 ? 'employee' : 'employees');
const STATE_LABEL = { draft: 'Draft', held: 'Processed · not released', final: 'Final · released' };
const STATE_ICON = { draft: 'fa-pen', held: 'fa-eye-slash', final: 'fa-lock' };

// Columns shown as text / plain numbers rather than rupees.
const isDayKey = (k) => /DAYS/.test(k);
const isTextKey = (k) => /REMARK|REASON|NAME|DIVISION|DEPARTMENT|OUTLET|ACCOUNT|UAN|ESIC NO|\(Y\/N\)/.test(k);
const argb = (c) => `#${String(c || '').slice(-6)}`;

function show(key, value) {
  if (value === '' || value == null) return <span style={muted}>—</span>;
  if (typeof value !== 'number' || isDayKey(key) || isTextKey(key)) return value;
  return <span style={{ color: value < 0 ? 'var(--danger)' : undefined }}>{fmt(value)}</span>;
}

/**
 * TDS per month, saved on leaving the box (it carries on to later months).
 * A save that fails puts the saved figure back in the box, so what is on
 * screen is never a figure the database does not have.
 */
function TdsCell({ value, onSave }) {
  const [text, setText] = useState(String(value ?? 0));
  const [saving, setSaving] = useState(false);
  useEffect(() => { setText(String(value ?? 0)); }, [value]);
  const save = async () => {
    const n = Math.max(0, Number(text) || 0);
    if (n === Number(value || 0)) return;
    setSaving(true);
    let ok = false;
    try { ok = (await onSave(n)) !== false; } finally { setSaving(false); }
    if (!ok) setText(String(value ?? 0));
  };
  return (
    <input className="form-input" type="number" min="0" value={text} disabled={saving}
      title="TDS per month — saved when you leave the box, and kept for the months after"
      onChange={(e) => setText(e.target.value)} onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      style={{ width: 80, padding: '3px 6px', fontSize: 12 }} />
  );
}

/**
 * The inline editor's box: as wide as the visible part of the sheet and
 * pinned to its left edge, so it stays in view however far the sheet is
 * scrolled sideways.
 */
function StickyBox({ children }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(null);
  useLayoutEffect(() => {
    const wrap = ref.current?.closest('.srv-grid-wrap');
    if (!wrap) return undefined;
    const fit = () => setWidth(wrap.clientWidth - 2);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);
    ref.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return () => ro.disconnect();
  }, []);
  return <div ref={ref} className="srv-editor-box" style={width ? { width } : undefined}>{children}</div>;
}

/**
 * Salary sheet review: every column of the month's salary sheet for every
 * employee, before it is downloaded. Cells that look wrong are coloured
 * (lib/salarySheetReview). While the month is a draft HR corrects the inputs
 * right here (paid days, late days, TDS; the rest in Details) and every
 * figure is worked out again. "Finalize" processes the payroll from exactly
 * these figures and releases the payslips — the final salary sheet and the
 * employees' payslips are then the same numbers.
 *
 * state: 'draft' (not processed) | 'held' (processed, not released) | 'final' (released).
 */
export default function RaniwalaSalaryReview({
  show: open, onClose, tenantId, month, year, lines, sections, notes = {}, state, releasedAt,
  readOnly, canEdit, daysLocked = false, stale = [], outletScoped = null, formulas = {}, ties = [],
  paidDaysOf, onPaidDays, lateOf, onLate, tdsOf, onTds, onDetails, onViewSlip,
  inputsStatus, unsavedCount = 0, onSaveInputs,
  onDownload, onCheckerPack, onFinalize, onReopen, busy, factoryOt = null,
  loadedAt = null, refreshing = false, onRefresh, me = null, reviewers = [], renderEditor = null,
}) {
  const [filter, setFilter] = useState('all'); // 'all' | 'issues' | 'error' | 'warn' | <anomaly code>
  const [search, setSearch] = useState('');
  // Quick filters (ids, lib/salarySheetFilters), their two day limits, a box
  // per column, and the sort. All of them apply together.
  const [quick, setQuick] = useState([]);
  const [lowPaid, setLowPaid] = useState(20);
  const [lowPresent, setLowPresent] = useState(20);
  const [colFilters, setColFilters] = useState({});
  const [showColFilters, setShowColFilters] = useState(true);
  // Filters open beside the sheet on a wide screen; on a tablet the sheet gets the room.
  const [showSidebar, setShowSidebar] = useState(() => typeof window === 'undefined' || window.innerWidth >= 1100);
  const [view, setView] = useState('all'); // CHECK_VIEWS id: which columns are on screen
  const [collapsed, setCollapsed] = useState(['pf-detail']); // sidebar sections folded
  const [sort, setSort] = useState(null); // { key, dir: 1 | -1 }
  const [showInactive, setShowInactive] = useState(false);
  const [prev, setPrev] = useState({});
  const [packBusy, setPackBusy] = useState(false);
  const [showChecker, setShowChecker] = useState(true);
  const [corrections, setCorrections] = useState(null); // attendance_audit_log rows of the month
  const [openList, setOpenList] = useState(null); // checker card opened: its employees and sign-off (its id)
  // Checkpoint per check — reviewer HR assigned + HR's tick (payroll_checker_signoffs): { [check id]: row }.
  const [signoffs, setSignoffs] = useState({});
  const [signoffsOff, setSignoffsOff] = useState(false); // table not on the database yet
  // HR (admin), the super admin and management assign and tick; everyone else reads.
  const canSign = ['admin', 'superadmin', 'management'].includes(me?.role);
  const sheetRef = useRef(null);
  // Payslip not generated yet: the employee open for editing right in the sheet (their id).
  const [editingId, setEditingId] = useState(null);
  const monthText = monthLabel(month, year);
  const pad2 = (n) => String(n).padStart(2, '0');
  const monthEndKey = `${year}-${pad2(month + 1)}-${pad2(new Date(year, month + 1, 0).getDate())}`;
  // Read again whenever Run Payroll reloads its figures (open, Refresh, back on the tab).
  const loadStamp = loadedAt ? new Date(loadedAt).getTime() : 0;

  // The browser's Back button closes the sheet, not the page behind it. Open
  // adds a history entry (same URL) for the sheet; Back steps off it and the
  // sheet closes. Closed any other way (×, Escape, Finalize) that entry is
  // taken off again, so the next Back leaves Run Payroll as before. Taken off
  // a moment later, and only if the sheet is still closed, so a quick
  // re-mount (React StrictMode) keeps it.
  const openRef = useRef(open);
  openRef.current = open;
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const st = window.history.state;
    if (!st?.salarySheetOpen) {
      window.history.pushState({ ...(st || {}), salarySheetOpen: `${Date.now()}-${Math.random()}` }, '');
    }
    const mine = window.history.state?.salarySheetOpen;
    let popped = false;
    const onPop = () => {
      if (window.history.state?.salarySheetOpen === mine) return;
      popped = true;
      onCloseRef.current?.();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (popped) return;
      setTimeout(() => {
        const stillOpen = openRef.current && mountedRef.current;
        if (!stillOpen && window.history.state?.salarySheetOpen === mine) window.history.back();
      }, 0);
    };
  }, [open]);

  // The month's attendance corrections (checker list point 9) — read-only.
  // Read again on each reload, so a correction made meanwhile shows; the list
  // on screen stays until the new one is in (cleared only for another month).
  const corrKey = useRef('');
  useEffect(() => {
    if (!open || !tenantId) return undefined;
    let cancelled = false;
    const key = `${tenantId}:${year}-${month}`;
    if (corrKey.current !== key) { corrKey.current = key; setCorrections(null); }
    fetchAttendanceCorrections(tenantId, `${year}-${pad2(month + 1)}-01`, monthEndKey).then(({ data, error }) => {
      if (cancelled) return;
      if (error) showToast('Could not load the attendance corrections: ' + error.message, 'warning');
      setCorrections((cur) => (error && cur ? cur : data || []));
    });
    return () => { cancelled = true; };
  }, [open, tenantId, month, year, loadStamp]); // eslint-disable-line react-hooks/exhaustive-deps

  // Last month's payslips: net pay (the "far from last month" check), bank
  // account (bank changed) and advance balance (Checker Pack).
  useEffect(() => {
    if (!open || !tenantId) return undefined;
    let cancelled = false;
    const pm = month === 0 ? 11 : month - 1;
    const py = month === 0 ? year - 1 : year;
    fetchPayroll(tenantId, pm, py, 'Compliance').then(({ data, error }) => {
      if (cancelled || error) return;
      setPrev(prevSlipInfo(data?.payslips || [], (s) => parseBreakdown(s).raniwala));
    });
    return () => { cancelled = true; };
  }, [open, tenantId, month, year, loadStamp]);

  // The month's sign-offs: read on open and on each reload, and live while open
  // (a tick shows on every open screen the moment it is saved).
  useEffect(() => {
    if (!open || !tenantId) return undefined;
    let cancelled = false;
    fetchCheckerSignoffs(tenantId, year, month).then(({ data, error, missing }) => {
      if (cancelled) return;
      setSignoffsOff(missing);
      if (error && !missing) showToast('Could not load the checkpoints: ' + error.message, 'warning');
      if (!error) setSignoffs(data);
    });
    return () => { cancelled = true; };
  }, [open, tenantId, month, year, loadStamp]);
  useEffect(() => {
    if (!open || !tenantId || signoffsOff) return undefined;
    return subscribeCheckerSignoffs(tenantId, (row) => {
      if (Number(row.year) !== year || Number(row.month) !== month + 1) return;
      setSignoffs((cur) => ({ ...cur, [row.check_id]: row }));
    });
  }, [open, tenantId, month, year, signoffsOff]);
  // A tick: the database checks it (who, order); the screen shows
  // only what it saved — a refused tick never shows as ticked.
  const saveSignoff = async (checkId, patch, existingId) => {
    const { data, error } = await saveCheckerSignoff(tenantId, year, month, checkId, patch, existingId);
    if (error) {
      showToast('Not saved: ' + (error.message || 'could not save the checkpoint'), 'error');
      const again = await fetchCheckerSignoffs(tenantId, year, month);
      if (!again.error) setSignoffs(again.data);
      return false;
    }
    setSignoffs((cur) => ({ ...cur, [checkId]: data }));
    return true;
  };

  const findings = useMemo(() => reviewAnomalies(lines, { prev, stale, ties, formulas }), [lines, prev, stale, ties, formulas]);
  const counts = useMemo(() => anomalyCounts(findings), [findings]);
  // Raniwala's payroll checker list (Dec 2026): what the checker looks at, on screen.
  // Corrections of the employees on this sheet (the outlet on screen).
  const lineIds = useMemo(() => new Set(lines.map((l) => String(l.id))), [lines]);
  const myCorrections = useMemo(() => (corrections ? corrections.filter((c) => lineIds.has(String(c.profile_id))) : null), [corrections, lineIds]);
  const highlights = useMemo(() => checkerHighlights(lines, findings, { ot: factoryOt, corrections: myCorrections, monthEnd: monthEndKey }),
    [lines, findings, factoryOt, myCorrections, monthEndKey]);
  const figures = useMemo(() => figuresIdOfLines(lines), [lines]);
  const showProblem = (code) => {
    if (!code) return;
    setFilter(code);
    const hit = (f) => (code === 'error' || code === 'warn' ? f.level === code : f.code === code);
    if (lines.some((l) => l.leaver && (findings[l.id] || []).some(hit))) setShowInactive(true);
  };
  // A checker card, clicked: its employees and its sign-off open below the
  // cards, and the salary sheet shows just those employees. Clicked again,
  // both close.
  const clickCheck = (h) => {
    const closing = openList === h.id;
    setOpenList(closing ? null : h.id);
    if (h.filter) {
      if (closing) { if (filter === h.filter) setFilter('all'); } else showProblem(h.filter);
    } else if (filter !== 'all' && highlights.some((x) => x.filter === filter)) {
      setFilter('all');
    }
  };
  const listInSheet = (code) => {
    showProblem(code);
    requestAnimationFrame(() => sheetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  // Edit an employee in the sheet (under their row). Inactive ones open their
  // list first. A row hidden by the filters on screen opens the side panel.
  const openEditor = (id) => {
    if (!renderEditor) return onDetails(id);
    const l = lines.find((x) => String(x.id) === String(id));
    if (l?.leaver) setShowInactive(true);
    setEditingId(id);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!document.querySelector(`[data-sheet-row="${CSS.escape(String(id))}"]`)) { setEditingId(null); onDetails(id); }
    }));
  };
  // A month processed meanwhile (payslips generated): nothing is edited any more.
  useEffect(() => { if (!canEdit) setEditingId(null); }, [canEdit]);

  // The open check follows the figures: one that is cleared closes.
  const listItem = openList ? highlights.find((h) => h.id === openList) || null : null;
  // The employees under a check, from the same lines and findings as the card.
  const peopleOf = (h) => {
    if (!h) return [];
    const person = (l, issue, amount = Number(l.record['NET PAY']) || 0) => ({
      id: l.id, code: l.record['EMP CODE'] || '', name: l.record['EMPLOYEE NAME'] || l.name, outlet: l.record.OUTLET || '',
      issue, amount, leaver: !!l.leaver, slip: l.slip || null,
    });
    if (h.id === 'bank-file') {
      const byId = Object.fromEntries(lines.map((l) => [String(l.id), l]));
      return bankPayout(lines.map(bankItem)).left.map((b) => {
        const l = byId[String(b.id)];
        return l ? person(l, `${b.reason}${b.bankName ? ` · ${b.bankName}` : ''}${b.bankAcc ? ` · a/c ${b.bankAcc}` : ''}`)
          : { id: b.id, code: b.code, name: b.name, outlet: b.outlet, issue: b.reason, amount: b.net };
      });
    }
    if (h.id === 'factory-ot') {
      return (factoryOt?.lines || []).map((o) => ({
        id: o.id, code: o.code, name: o.name, outlet: o.outlet, amount: Number(o.pay) || 0,
        issue: `${o.hours} h${o.hrSet ? ` — set by HR, attendance ${Math.round((Number(o.attHours) || 0) * 100) / 100} h` : ' from attendance'}`
          + `${o.released != null && Number(o.released) !== Number(o.pay) ? ` · released ${fmt(o.released)}` : ''}${o.bankAcc ? '' : ' · no bank account'}`,
      }));
    }
    if (h.id === 'corrections') {
      const byId = Object.fromEntries(lines.map((l) => [String(l.id), l]));
      const list = attendanceCorrections(myCorrections || [], { monthEnd: monthEndKey, who: (id) => {
        const l = byId[String(id)];
        return l ? { name: l.record['EMPLOYEE NAME'] || l.name, code: l.record['EMP CODE'] || '' } : { name: '', code: '' };
      } }).filter((c) => !c.bulk && c.flags);
      const by = {};
      list.forEach((c) => {
        const e = (by[c.profileId] ||= { c, n: 0, flags: new Set() });
        e.n += 1;
        c.flags.split('; ').forEach((f) => e.flags.add(f.replace(/ \(.*\)$/, '')));
      });
      return Object.values(by).sort((a, b) => b.n - a.n).map(({ c, n, flags }) => {
        const l = byId[String(c.profileId)];
        const issue = `${n} correction${n === 1 ? '' : 's'}: ${[...flags].join(', ')}`;
        return l ? { ...person(l, issue), amount: null } : { id: c.profileId, code: c.code, name: c.name || 'Unknown', outlet: '', issue, amount: null };
      });
    }
    if (!h.filter) return [];
    const codes = h.id === 'no-number' ? ['no-uan', 'no-esic-no'] : null;
    const hit = (f) => (h.filter === 'error' ? f.level === 'error' : codes ? codes.includes(f.code) : f.code === h.filter);
    return lines
      .filter((l) => (findings[l.id] || []).some(hit))
      .map((l) => person(l, (findings[l.id] || []).filter(hit).map((f) => f.text).join('; ')))
      .sort((a, b) => Number(a.leaver) - Number(b.leaver) || String(a.name).localeCompare(String(b.name)));
  };
  const listPeople = useMemo(() => peopleOf(listItem), [listItem, lines, findings, factoryOt, myCorrections]); // eslint-disable-line react-hooks/exhaustive-deps
  const toneCount = (tone) => highlights.filter((h) => h.tone === tone).length;

  // Every column the download has, part columns (two-run month) included.
  const allSections = useMemo(() => {
    const known = new Set(sections.flatMap((s) => s.keys));
    const extra = [...new Set(lines.flatMap((l) => Object.keys(l.record)))].filter((k) => !known.has(k));
    return extra.length ? [...sections, { title: 'TWO-RUN MONTH (EACH PART)', color: 'FF808080', keys: extra }] : sections;
  }, [sections, lines]);
  // Code and name live in the frozen first column.
  const allCols = allSections.map((s) => ({ ...s, keys: s.keys.filter((k) => k !== 'EMP CODE' && k !== 'EMPLOYEE NAME') }))
    .filter((s) => s.keys.length);
  const allKeys = allCols.flatMap((s) => s.keys);
  // A check view shows only its columns (in the sheet's order).
  const viewKeys = CHECK_VIEWS.find((v) => v.id === view)?.keys || null;
  const cols = viewKeys
    ? allCols.map((s) => ({ ...s, keys: s.keys.filter((k) => viewKeys.includes(k)) })).filter((s) => s.keys.length)
    : allCols;
  const keys = cols.flatMap((s) => s.keys);

  const ctx = {
    lowPaid: Number(lowPaid) || 0,
    lowPresent: Number(lowPresent) || 0,
    monthStart: `${year}-${pad2(month + 1)}-01`,
    monthEnd: `${year}-${pad2(month + 1)}-${pad2(new Date(year, month + 1, 0).getDate())}`,
  };
  const numeric = useMemo(() => numericColumns(lines, allKeys), [lines, allKeys.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = search.trim().toLowerCase();
  const matchesIssue = (l) => {
    const f = findings[l.id] || [];
    if (filter === 'all') return true;
    if (filter === 'issues') return f.some((x) => x.level !== 'info');
    if (filter === 'error' || filter === 'warn') return f.some((x) => x.level === filter);
    return f.some((x) => x.code === filter);
  };
  const shown = applySheetFilters(
    lines.filter((l) => matchesIssue(l)
      && (!q || `${l.name} ${l.record['EMP CODE'] || ''} ${l.record.DEPARTMENT || ''} ${l.record.DIVISION || ''} ${l.record.OUTLET || ''}`.toLowerCase().includes(q))),
    { quick, ctx, columns: colFilters, numeric, sort },
  );
  // Working employees on top; the inactive ones only when HR opens their list.
  const shownActive = shown.filter((l) => !l.leaver);
  const shownInactive = shown.filter((l) => l.leaver);
  const visible = showInactive ? [...shownActive, ...shownInactive] : shownActive;
  const inactiveAll = lines.filter((l) => l.leaver).length;
  const inactiveErrors = lines.filter((l) => l.leaver && (findings[l.id] || []).some((x) => x.level === 'error')).length;
  // What the sidebar counts: the lists on screen (inactive only when open).
  const pool = lines.filter((l) => showInactive || !l.leaver);
  const poolCounts = anomalyCounts(Object.fromEntries(pool.filter((l) => findings[l.id]).map((l) => [l.id, findings[l.id]])));
  const countOf = (id) => pool.filter((l) => quickFilterMatches(l, id, ctx)).length;
  const sumOf = (list, k) => list.reduce((t, l) => t + (typeof l.record[k] === 'number' ? l.record[k] : 0), 0);
  const filtersOn = filter !== 'all' || !!q || quick.length > 0 || Object.values(colFilters).some((v) => String(v).trim());
  const clearFilters = () => { setFilter('all'); setSearch(''); setQuick([]); setColFilters({}); };
  const sortBy = (key) => setSort((cur) => (cur?.key !== key ? { key, dir: 1 } : cur.dir === 1 ? { key, dir: -1 } : null));
  const sortMark = (key) => (sort?.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : '');
  const issueLabel = (f) => ANOMALY_TYPES[f]?.label || { issues: 'Issues', error: 'Errors', warn: 'Warnings' }[f];
  const sortLabel = sort ? `${sort.key === 'name' ? 'Name' : sort.key} ${sort.dir === 1 ? '▲' : '▼'}` : '';
  // Every filter on, as a pill HR can remove one by one.
  const pills = [
    filter !== 'all' && { id: 'issue', label: `Problem: ${issueLabel(filter)}`, remove: () => setFilter('all') },
    ...quick.map((id) => ({ id, label: filterLabel(id, ctx), remove: () => setQuick((cur) => cur.filter((x) => x !== id)) })),
    ...Object.entries(colFilters).filter(([, v]) => String(v).trim()).map(([k, v]) => ({
      id: `col:${k}`, label: `${k}: ${String(v).trim()}`,
      remove: () => setColFilters((cur) => { const next = { ...cur }; delete next[k]; return next; }),
    })),
    q && { id: 'search', label: `Search: "${search.trim()}"`, remove: () => setSearch('') },
    sort && { id: 'sort', label: `Sorted: ${sortLabel}`, remove: () => setSort(null), muted: true },
  ].filter(Boolean);
  // The filters on, in words, for the top of a "shown rows" download.
  const filterNote = () => [
    filter !== 'all' && issueLabel(filter),
    ...quick.map((id) => filterLabel(id, ctx)),
    ...Object.entries(colFilters).filter(([, v]) => String(v).trim()).map(([k, v]) => `${k} ${String(v).trim()}`),
    q && `search "${search.trim()}"`,
    sort && `sorted by ${sort.key === 'name' ? 'name' : sort.key} ${sort.dir === 1 ? '▲' : '▼'}`,
    showInactive && shownInactive.length ? `with ${shownInactive.length} inactive (listed last)` : 'working employees only',
  ].filter(Boolean).join(' · ');
  const downloadShown = () => onDownload(false, { ids: visible.map((l) => l.id), note: filterNote() });

  const netTotal = lines.reduce((s, l) => s + (Number(l.record['NET PAY']) || 0), 0);
  // PF and ESIC for the month, the way the challans need them.
  // On the rows on screen, so a filter (e.g. "PF only") shows its own totals.
  const total = (k, only) => visible.reduce((s, l) => s + (only && l.record[only] !== 'Y' ? 0 : Number(l.record[k]) || 0), 0);
  const statutory = [
    { name: 'PF', on: visible.filter((l) => l.record['PF (Y/N)'] === 'Y').length, wage: total('PF WAGE', 'PF (Y/N)'),
      ee: total('PF EMPLOYEE'), er: total('PF EMPLOYER'), eeRate: RANIWALA_RULES.pfEmployeeRate, erRate: RANIWALA_RULES.pfEmployerRate },
    { name: 'ESIC', on: visible.filter((l) => l.record['ESIC (Y/N)'] === 'Y').length, wage: total('ESIC WAGE', 'ESIC (Y/N)'),
      ee: total('ESIC EMPLOYEE'), er: total('ESIC EMPLOYER'), eeRate: RANIWALA_RULES.esicEmployeeRate, erRate: RANIWALA_RULES.esicEmployerRate },
  ];
  const notTied = counts.byCode.mismatch || 0;

  const finalize = () => {
    if (outletScoped) {
      return showToast(`Only ${outletScoped} is on screen — switch the outlet to All outlets to finalize the month for everyone`, 'warning');
    }
    if (counts.error) {
      setFilter('error');
      if (inactiveErrors) setShowInactive(true);
      return showToast(`${counts.error} employee(s) have a red error — correct them before finalizing`, 'error');
    }
    const warnText = counts.warn ? `\n\n${counts.warn} employee(s) still have a warning (amber). Finalize anyway?` : '';
    const msg = state === 'held'
      ? `Finalize the ${monthText} salary sheet and release the payslips to employees?\n\n${lines.length} employees · net pay ${fmt(netTotal)}${warnText}`
      : `Finalize the ${monthText} salary sheet?\n\nPayroll is processed from exactly these figures for all ${lines.length} employees`
        + ` — net pay ${fmt(netTotal)} — and the payslips are released to employees.`
        + ` To change anything after this, use Reopen for corrections.${warnText}`;
    if (!confirm(msg)) return;
    onFinalize();
  };

  const stickyCol = (extra = {}) => ({ position: 'sticky', left: 0, zIndex: 2, background: 'var(--surface)', ...extra });
  const th = { padding: '6px 8px', fontSize: 11, whiteSpace: 'nowrap', borderBottom: '1px solid var(--border)', background: 'var(--surface)' };

  const renderCell = (l, key) => {
    const value = l.record[key];
    if (canEdit && !(daysLocked && isDayKey(key))) {
      if (key === 'PAID DAYS') {
        return (
          <input className="form-input" type="number" min="0" step="0.5" value={paidDaysOf(l.id)}
            onChange={(e) => onPaidDays(l.id, parseFloat(e.target.value) || 0)}
            style={{ width: 64, padding: '3px 6px', fontSize: 12 }} title="Paid days after the late deduction — saved as you type" />
        );
      }
      if (key === 'LATE DEDUCTION DAYS') {
        return (
          <input className="form-input" type="number" min="0" step="0.5" placeholder="0" value={lateOf(l.id) || ''}
            onChange={(e) => onLate(l.id, Math.max(0, parseFloat(e.target.value) || 0))}
            style={{ width: 56, padding: '3px 6px', fontSize: 12 }} title="Days taken off the paid days for late coming" />
        );
      }
      if (key === 'TDS') {
        return (
          <>
            <TdsCell value={tdsOf(l.id)} onSave={(n) => onTds(l.id, n)} />
            {Number(value) !== Number(tdsOf(l.id) || 0) && <div style={small}>taken {fmt(value || 0)}</div>}
          </>
        );
      }
    }
    return show(key, value);
  };

  const banner = state === 'final'
    ? { color: 'var(--success)', bg: 'var(--success-light)', icon: 'fa-lock', text: <>This is the <strong>final salary sheet</strong> for {monthText}{releasedAt ? `, released to employees on ${new Date(releasedAt).toLocaleString('en-IN')}` : ''}. These are the figures on the employees&apos; payslips.</> }
    : state === 'held'
      ? { color: 'var(--warning)', bg: 'var(--warning-light)', icon: 'fa-eye-slash', text: <>Payroll is processed but <strong>not released</strong>: employees cannot see their payslips yet. To correct a figure, use <strong>Reopen for corrections</strong>; when it is right, <strong>Finalize &amp; release</strong>.</> }
      : { color: 'var(--primary)', bg: 'var(--primary-light)', icon: 'fa-pen', text: readOnly
        ? <>Draft — payroll is not processed yet. Read only.</>
        : <>Draft — check every figure. Paid days, late deduction days and TDS can be changed right in the sheet; <strong>Edit</strong> on a row opens everything else for that employee under it (bank, UAN / ESIC no., salary, retention, PF / ESIC, arrears, advance). Every figure is worked out again as you change them. When it is right, <strong>Finalize</strong>.</> };

  // Sidebar groups: Working / Inactive are the two lists, not filters here.
  const groups = FILTER_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((it) => it.id !== 'active' && it.id !== 'inactive') }))
    .filter((g) => g.items.length)
    .map((g) => ({ ...g, exclusive: g.exclusive && g.items.length > 1 }));

  // One filter line in the sidebar: tick / radio, label, how many match.
  const sideRow = ({ key, on, radio, label, count, dot, onClick }) => (
    <label key={key} style={{
      display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
      background: on ? 'var(--primary-light)' : 'transparent', color: on ? 'var(--primary-dark)' : 'var(--text)',
      fontWeight: on ? 600 : 400, opacity: count === 0 && !on ? 0.45 : 1,
    }}>
      <input type={radio ? 'radio' : 'checkbox'} checked={on} onChange={onClick} style={{ margin: 0, accentColor: 'var(--primary)' }} />
      {dot && <span style={{ width: 8, height: 8, borderRadius: '50%', background: dot, flexShrink: 0 }} />}
      <span style={{ flex: 1, lineHeight: 1.3 }}>{label}</span>
      {count != null && (
        <span style={{
          fontSize: 11, minWidth: 24, textAlign: 'center', padding: '1px 6px', borderRadius: 10,
          background: on ? 'var(--primary)' : 'var(--bg)', color: on ? '#fff' : 'var(--text-secondary)',
        }}>{count}</span>
      )}
    </label>
  );
  // A foldable sidebar section; the badge counts the filters on in it.
  const sideSection = (id, title, onCount, body) => {
    const closed = collapsed.includes(id);
    return (
      <div key={id} style={{ borderTop: '1px solid var(--border)', padding: '6px 0' }}>
        <button type="button" onClick={() => setCollapsed((c) => (closed ? c.filter((x) => x !== id) : [...c, id]))}
          style={{
            display: 'flex', width: '100%', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: '4px 8px',
            cursor: 'pointer', fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase', color: 'var(--text-secondary)',
          }}>
          <i className={`fas fa-chevron-${closed ? 'right' : 'down'}`} style={{ fontSize: 9, width: 10 }} />
          <span style={{ flex: 1, textAlign: 'left' }}>{title}</span>
          {onCount > 0 && <span style={{ background: 'var(--primary)', color: '#fff', borderRadius: 10, padding: '0 6px', fontSize: 10 }}>{onCount}</span>}
        </button>
        {!closed && <div style={{ marginTop: 2 }}>{body}</div>}
      </div>
    );
  };

  // One grid: the working employees, and again for the inactive list.
  const renderGrid = (list, emptyText) => (
        <div className="srv-grid-wrap">
          <table className="srv-grid">
            <thead>
              <tr>
                <th rowSpan={showColFilters ? 3 : 2} onClick={() => sortBy('name')} title="Sort by name"
                  className="srv-colhead" style={{ ...th, ...stickyCol({ zIndex: 4, top: 0, position: 'sticky', minWidth: 230 }), cursor: 'pointer', textAlign: 'left' }}>Employee{sortMark('name')}</th>
                {cols.map((s) => (
                  <th key={s.title} colSpan={s.keys.length}
                    style={{ ...th, position: 'sticky', top: 0, zIndex: 3, background: argb(s.color), color: '#fff', textAlign: 'center', letterSpacing: 0.5 }}>
                    {s.title}
                  </th>
                ))}
              </tr>
              <tr>
                {keys.map((k) => (
                  <th key={k} title={`${notes[k] ? `${notes[k]}\n\n` : ''}Click to sort`} onClick={() => sortBy(k)} className="srv-colhead"
                    style={{ ...th, position: 'sticky', top: 27, zIndex: 3, textAlign: isTextKey(k) ? 'left' : 'right', cursor: 'pointer', userSelect: 'none' }}>
                    {k}{sortMark(k)}
                  </th>
                ))}
              </tr>
              {showColFilters && (
                <tr>
                  {keys.map((k) => {
                    const text = colFilters[k] || '';
                    const bad = parseColumnFilter(text, numeric.has(k)) === false;
                    return (
                      <th key={k} style={{ ...th, position: 'sticky', top: 54, zIndex: 3, padding: '3px 4px' }}>
                        <input className="form-input" value={text} onChange={(e) => setColFilters((cur) => ({ ...cur, [k]: e.target.value }))}
                          placeholder={numeric.has(k) ? '<20 · >0 · 10-20' : /\(Y\/N\)/.test(k) ? 'Y or N' : 'contains…'}
                          title={numeric.has(k)
                            ? 'Numbers: <20, >0, >=5, =0 (or 0), !=0, 10-20, blank, !blank'
                            : 'Text: part of the value; =exact; !not containing; blank; !blank'}
                          style={{ width: '100%', minWidth: 70, padding: '2px 5px', fontSize: 11, fontWeight: 400, borderColor: bad ? 'var(--danger)' : text ? 'var(--primary)' : undefined }} />
                      </th>
                    );
                  })}
                </tr>
              )}
            </thead>
            <tbody>
              {list.length === 0 && (
                <tr><td colSpan={keys.length + 1} style={{ textAlign: 'center', padding: 28, ...muted }}>{emptyText}{filtersOn ? ' — ' : ''}{filtersOn && <button className="btn btn-outline btn-sm" onClick={clearFilters}>Clear all filters</button>}</td></tr>
              )}
              {list.map((l) => {
                const f = findings[l.id] || [];
                const worst = worstLevel(f.filter((x) => x.level !== 'info'));
                const byKey = {};
                f.forEach((x) => { (byKey[x.key] || (byKey[x.key] = [])).push(x); });
                const editing = editingId === l.id && canEdit && !!renderEditor;
                return (
                  <Fragment key={l.id}>
                  <tr data-sheet-row={l.id} className={editing ? 'srv-row-editing' : undefined}>
                    <td className="srv-sticky" style={{ ...stickyCol({ background: undefined, maxWidth: 300 }), padding: '6px 8px', borderBottom: '1px solid var(--border-light)', borderLeft: worst ? `3px solid ${LEVEL_FG[worst]}` : '3px solid transparent' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="srv-emp-name" title={l.name}>{l.name}</div>
                          <div style={small}>
                            {[l.record['EMP CODE'], l.record.OUTLET].filter(Boolean).join(' · ')}
                            {l.leaver && <span style={{ color: 'var(--danger)' }}> · Inactive</span>}
                            {worst && (
                              <span title={f.filter((x) => x.level !== 'info').map((x) => `• ${ANOMALY_TYPES[x.code]?.label}: ${x.text}`).join('\n')}
                                style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: LEVEL_FG[worst], border: `1px solid ${LEVEL_FG[worst]}`, borderRadius: 10, padding: '0 6px', cursor: 'help' }}>
                                <i className={`fas ${LEVEL_ICON[worst]}`} /> {f.filter((x) => x.level !== 'info').length}
                              </span>
                            )}
                          </div>
                        </div>
                        {l.slip ? (
                          <button className="btn btn-outline btn-sm" style={{ padding: '2px 6px' }} title="View payslip" onClick={() => onViewSlip(l.slip)}><i className="fas fa-eye" /></button>
                        ) : canEdit ? (
                          <button className={`btn btn-sm ${editing ? 'btn-primary' : 'btn-outline'}`} style={{ padding: '2px 6px', fontSize: 11 }}
                            title={editing ? 'Editing below — press Done to close' : 'Edit everything for this employee right here: bank, UAN / ESIC no., salary, retention, PF / ESIC, TDS, arrear / incentive, advance'}
                            aria-expanded={editing}
                            onClick={() => (editing ? null : openEditor(l.id))}>
                            <i className={`fas ${editing ? 'fa-pen' : 'fa-edit'}`} /> {editing ? 'Editing' : 'Edit'}
                          </button>
                        ) : null}
                      </div>
                    </td>
                    {keys.map((k) => {
                      const cell = byKey[k] || [];
                      const lv = worstLevel(cell);
                      return (
                        <td key={k} title={cell.map((x) => x.text).join('\n') || undefined}
                          style={{
                            padding: '5px 8px', borderBottom: '1px solid var(--border-light)', whiteSpace: k === 'ARREAR REMARK' ? 'normal' : 'nowrap',
                            textAlign: isTextKey(k) ? 'left' : 'right', background: lv ? LEVEL_BG[lv] : undefined,
                            fontWeight: k === 'NET PAY' ? 700 : undefined, maxWidth: k === 'ARREAR REMARK' ? 220 : undefined,
                          }}>
                          {lv && lv !== 'info' && <i className={`fas ${LEVEL_ICON[lv]}`} style={{ color: LEVEL_FG[lv], marginRight: 4, fontSize: 10 }} />}
                          {renderCell(l, k)}
                          {cell.filter((x) => x.level !== 'info').map((x, i) => (
                            <div key={i} style={{ fontSize: 10, color: LEVEL_FG[x.level], whiteSpace: 'normal', maxWidth: 200, textAlign: 'left' }}>{x.text}</div>
                          ))}
                        </td>
                      );
                    })}
                  </tr>
                  {editing && (
                    <tr className="srv-editor-row">
                      <td colSpan={keys.length + 1} style={{ padding: 0, borderBottom: '2px solid var(--primary)' }}>
                        <StickyBox>{renderEditor(l.id, () => setEditingId(null))}</StickyBox>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
            {list.length > 0 && (
              <tfoot>
                <tr>
                  <td style={{ ...stickyCol({ bottom: 0, zIndex: 3 }), padding: '6px 8px', fontWeight: 700, borderTop: '2px solid var(--border)' }}>
                    Total · {list.length}
                  </td>
                  {keys.map((k) => (
                    <td key={k} style={{ position: 'sticky', bottom: 0, background: 'var(--surface)', padding: '6px 8px', fontWeight: 700, textAlign: 'right', borderTop: '2px solid var(--border)', whiteSpace: 'nowrap' }}>
                      {isDayKey(k) || isTextKey(k) || !sumOf(list, k) ? '' : fmt(sumOf(list, k))}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
  );

  const periodText = `${new Date(year, month, 1).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${new Date(year, month + 1, 0).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const titleText = `Salary Sheet Review — ${monthText}`;
  const loadedText = loadedAt ? new Date(loadedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';
  const saving = state === 'draft' && !readOnly && inputsStatus === 'saving';
  const notSaved = state === 'draft' && !readOnly && inputsStatus === 'error';
  const syncDot = refreshing || saving ? 'is-busy' : notSaved ? 'is-bad' : unsavedCount > 0 ? 'is-unsaved' : '';

  return (
    <Modal
      show={open} onClose={onClose} fullScreen className="modal-wide"
      ariaLabel={titleText}
      title={(
        <span className="srv-title">
          <span className="srv-title-text">{titleText}</span>
          <span className={`srv-status is-${state}`}>
            <i className={`fas ${STATE_ICON[state] || 'fa-pen'}`} /> {STATE_LABEL[state] || state}{state === 'draft' && readOnly ? ' · read only' : ''}
          </span>
          <span className="srv-title-sub">Pay period {periodText}</span>
        </span>
      )}
      footer={(
        <div className="srv-footer">
          <div className="srv-footer-stats">
            <span className="srv-stat"><strong>{lines.length}</strong> employees</span>
            <span className="srv-stat">Net pay <strong>{fmt(netTotal)}</strong></span>
            <span className="srv-stat" title="The same ID is on the salary sheet, the Checker Pack and the bank file of these figures. Any change to a net pay or a bank account gives a new ID — check the ID on what you are given matches.">
              Figures ID <code>{figures}</code>
            </span>
            {saving && <span className="srv-stat"><i className="fas fa-spinner fa-spin" /> Saving…</span>}
            {notSaved && <span className="srv-stat" style={{ color: 'var(--danger)' }}><i className="fas fa-exclamation-circle" /> Not saved</span>}
            {state === 'draft' && !readOnly && inputsStatus === 'saved' && unsavedCount === 0 && (
              <span className="srv-stat" style={{ color: 'var(--success)' }}><i className="fas fa-check" /> All saved</span>
            )}
            {state === 'draft' && !readOnly && unsavedCount > 0 && (
              <button className="btn btn-outline btn-sm" onClick={onSaveInputs} disabled={inputsStatus === 'saving'}><i className="fas fa-save" /> Save ({unsavedCount})</button>
            )}
          </div>
          <div className="srv-footer-actions">
            <button className="btn btn-outline btn-sm" onClick={() => onDownload(false)} disabled={busy}>
              <i className="fas fa-file-excel" /> {state === 'final' ? 'Download final salary sheet' : state === 'held' ? 'Download (not released)' : 'Download draft'}
            </button>
            {onCheckerPack && (
              <button className="btn btn-outline btn-sm" disabled={busy || packBusy || !lines.length || corrections === null}
                onClick={async () => { setPackBusy(true); try { await onCheckerPack({ findings, prev, corrections: corrections || [] }); } finally { setPackBusy(false); } }}
                title="Payroll checker's workbook: headcount bridge, outlet totals, gross check, PF / ESIC / TDS, bank file check, every list to look through, an attendance sample and the 22-point sign-off">
                <i className={`fas ${packBusy ? 'fa-spinner fa-spin' : 'fa-clipboard-check'}`} /> Checker Pack
              </button>
            )}
            <button className={`btn btn-sm ${filtersOn ? 'btn-primary' : 'btn-outline'}`} onClick={downloadShown} disabled={busy || !visible.length}
              title="Download only the rows on screen now (inactive ones only when their list is open), in this order, with the filters written on the sheet">
              <i className="fas fa-filter" /> Download shown rows ({visible.length})
            </button>
            {lines.some((l) => l.leaver) && (
              <button className="btn btn-outline btn-sm" onClick={() => onDownload(true)} disabled={busy}>
                <i className="fas fa-file-excel" /> Inactive sheet
              </button>
            )}
            {!readOnly && <span className="srv-footer-sep" aria-hidden="true" />}
            {!readOnly && state !== 'draft' && (
              <button className="btn btn-outline btn-sm" style={{ color: 'var(--danger)' }} onClick={onReopen} disabled={busy}
                title={state === 'final' ? 'Deletes the processed payslips (employees stop seeing them) so the figures can be corrected and finalized again' : 'Deletes the processed payslips so the figures can be corrected'}>
                <i className="fas fa-undo" /> Reopen for corrections
              </button>
            )}
            {!readOnly && state !== 'final' && (
              <button className="btn btn-success btn-sm btn-finalize" onClick={finalize} disabled={busy || !lines.length}
                title={outletScoped ? 'Switch to All outlets to finalize' : counts.error ? 'Correct the red errors first' : 'Process the payroll from these figures and release the payslips to employees'}>
                {busy
                  ? <><div className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} /> Finalizing…</>
                  : <><i className="fas fa-check-double" /> {state === 'held' ? 'Finalize & release' : 'Finalize salary sheet'}</>}
              </button>
            )}
          </div>
        </div>
      )}
    >
     <div className="srv">
      <div className="srv-sync" role="status" aria-live="polite">
        <span className={`srv-sync-dot ${syncDot}`} aria-hidden="true" />
        <span>
          {refreshing
            ? 'Reading the latest saved figures…'
            : <>Same figures as Run Payroll{loadedText ? <> · read from the database at <strong style={{ color: 'var(--text)' }}>{loadedText}</strong></> : ''}</>}
          {unsavedCount > 0 && !refreshing && <> · {unsavedCount} employee(s) typed, saving</>}
        </span>
        {onRefresh && (
          <button type="button" className="srv-link-btn" onClick={onRefresh} disabled={refreshing || busy}
            title="Read every figure again from the database: attendance, bank details, arrears, advances, TDS and the paid / late days saved elsewhere">
            <i className={`fas fa-sync-alt ${refreshing ? 'fa-spin' : ''}`} /> Refresh
          </button>
        )}
      </div>

      <div className="srv-banner" style={{ '--srv-tone': banner.color }}>
        <i className={`fas ${banner.icon}`} />
        <span>
          {banner.text}
          {state === 'draft' && canEdit && daysLocked && <> Two-run month: paid days are set in each part, not here.</>}
          {outletScoped && state !== 'final' && !readOnly && (
            <div className="srv-banner-note">
              <i className="fas fa-store" /> Only <strong>{outletScoped}</strong> is shown. Switch to All outlets to finalize — the final sheet covers every employee.
            </div>
          )}
        </span>
      </div>

      <section className="srv-section" aria-label="Payroll summary">
        <div className="srv-summary">
          {statutory.map((st) => (
            <div key={st.name} className="srv-card">
              <div className="srv-card-head">
                <span className="srv-card-title">{st.name} summary</span>
                <span className="srv-chip" title={filtersOn || !showInactive ? 'Totals of the rows on screen — a filter shows its own totals' : 'Totals of every row'}>
                  {st.on} of {visible.length} employees{filtersOn || !showInactive ? ' shown' : ''}
                </span>
              </div>
              <dl className="srv-figs">
                <dt>Employees</dt><dd>{st.on}</dd>
                <dt>Total {st.name} wage</dt><dd>{fmt(st.wage)}</dd>
                <dt>Employee {st.eeRate}%</dt><dd className="is-deduct">{fmt(st.ee)}</dd>
                <dt>Company {st.erRate}%</dt><dd>{fmt(st.er)}</dd>
                <dt className="is-total">To deposit</dt><dd className="is-total">{fmt(st.ee + st.er)}</dd>
              </dl>
            </div>
          ))}
          <div className={`srv-card srv-recon ${notTied ? 'is-bad' : 'is-ok'}`} title={ties.map((t) => `${t.key} = ${t.label}`).join('\n')}>
            <div className="srv-card-head">
              <span className="srv-card-title">Payroll reconciliation</span>
              <span className="srv-chip">{lines.length} employees</span>
            </div>
            <div className="srv-recon-status">
              <i className={`fas ${notTied ? 'fa-times-circle' : 'fa-check-circle'}`} />
              <span style={{ flex: 1 }}>{notTied ? `${notTied} employee(s) do not add up` : `Every line adds up (${lines.length})`}</span>
              {notTied > 0 && (
                <button type="button" className="srv-link-btn" style={{ color: 'inherit' }} onClick={() => listInSheet('mismatch')}>List them</button>
              )}
            </div>
            <div className="srv-recon-note">
              Checked on each line: earned gross = Basic + HRA, total earnings, PF / ESIC on their wage, total deductions, net pay, earned CTC, advance balance. Hover for the list.
            </div>
          </div>
        </div>
      </section>

      <section className="srv-checker" aria-label="For the payroll checker">
        <div className="srv-section-head" style={{ marginBottom: 0 }}>
          <i className="fas fa-clipboard-check" style={{ color: 'var(--primary)' }} />
          <strong style={{ fontSize: 14 }}>For the payroll checker</strong>
          <span className="srv-tally">
            {toneCount('bad') > 0 && <span className="srv-chip is-bad"><i className="fas fa-times-circle" /> {toneCount('bad')} error{toneCount('bad') === 1 ? '' : 's'}</span>}
            {toneCount('warn') > 0 && <span className="srv-chip is-warn"><i className="fas fa-exclamation-triangle" /> {toneCount('warn')} warning{toneCount('warn') === 1 ? '' : 's'}</span>}
            {toneCount('info') > 0 && <span className="srv-chip is-info"><i className="fas fa-info-circle" /> {toneCount('info')} note{toneCount('info') === 1 ? '' : 's'}</span>}
            {toneCount('bad') + toneCount('warn') === 0 && <span className="srv-chip is-ok"><i className="fas fa-check-circle" /> Nothing to fix</span>}
          </span>
          <span className="srv-section-hint">
            {highlights.length > 1
              ? 'Click a card to see its employees, assign an employee to review it, and tick it once it is checked.'
              : 'Nothing to look at beyond the bank file — click the card to tick it.'}
          </span>
          <button type="button" className="btn btn-outline btn-sm" style={{ padding: '2px 10px' }} onClick={() => setShowChecker((v) => !v)} aria-expanded={showChecker}>
            <i className={`fas fa-chevron-${showChecker ? 'up' : 'down'}`} /> {showChecker ? 'Hide' : 'Show'}
          </button>
        </div>
        {showChecker && (
          <>
            <div className="srv-checks">
              {highlights.map((h) => {
                const tone = TONE[h.tone] || TONE.info;
                const on = openList === h.id;
                const more = h.names.length - NAMES_SHOWN;
                const so = signoffs[h.id];
                const done = isChecked(so);
                const drift = signoffDrift(so, h.count);
                return (
                  <Fragment key={h.id}>
                    <div className={`srv-check tone-${h.tone || 'info'} is-clickable${on ? ' is-on' : ''}${done ? ' is-done' : ''}`}
                      role="button" tabIndex={0} aria-expanded={on}
                      onClick={() => clickCheck(h)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); clickCheck(h); } }}
                      title={on ? 'Click to close' : 'Click to see the employees under this check and sign it off'}>
                      <div className="srv-check-top">
                        <span className="srv-check-icon"><i className={`fas ${tone.icon}`} /></span>
                        <span className="srv-check-title">
                          <span className="srv-check-level">{tone.label}</span>
                          {h.title}
                        </span>
                        {h.id !== 'bank-file' && (
                          <span className="srv-check-count" title={h.inactive ? `${h.count - h.inactive} working + ${h.inactive} on the inactive sheet` : undefined}>
                            {h.count}
                            <small>{countUnit(h.id, h.count)}</small>
                            {h.inactive > 0 && <small>incl. {h.inactive} inactive</small>}
                          </span>
                        )}
                      </div>
                      <div className="srv-check-detail" title={h.detail}>{h.detail}</div>
                      {h.names.length > 0 && (
                        <ul className="srv-check-names">
                          {h.names.slice(0, NAMES_SHOWN).map((n) => <li key={n}>{n}</li>)}
                          {more > 0 && <li className="srv-more">+{more} more — click to see all</li>}
                        </ul>
                      )}
                      <div className="srv-check-foot">
                        <span className={`srv-mini-step${done ? ' is-on' : ''}`} title={done ? `Checked by ${so.checked_name || ''}` : 'Not checked yet'}>
                          <i className={`fas ${done ? 'fa-check-circle' : 'fa-circle'}`} /> {done ? 'Checked' : 'Not checked'}
                        </span>
                        {so?.assigned_name && <span className="srv-mini-step" title="Reviewer assigned by HR"><i className="fas fa-user-check" /> {so.assigned_name}</span>}
                        {drift != null && <span className="srv-tag is-warn" title={`Ticked when it was ${drift}`}>changed since checked</span>}
                      </div>
                    </div>
                    {on && listItem && (
                      <div className="srv-check-open">
                        <CheckerCheckPanel
                          item={{ ...listItem, amountLabel: listItem.id === 'factory-ot' ? 'OT amount' : 'Net pay',
                            peopleNote: listItem.id === 'corrections' ? 'every correction is in the Checker Pack › Attendance corrections' : '' }}
                          people={listPeople}
                          signoff={signoffs[listItem.id] || null}
                          me={me} canSign={canSign} unavailable={signoffsOff}
                          onSave={saveSignoff} reviewers={reviewers}
                          onClose={() => clickCheck(listItem)}
                          canEdit={canEdit} onDetails={openEditor} onViewSlip={onViewSlip}
                          sheetFiltered={!!listItem.filter && filter === listItem.filter}
                        />
                      </div>
                    )}
                  </Fragment>
                );
              })}
            </div>
          </>
        )}
      </section>

      <div className="srv-sheet" ref={sheetRef} style={{ scrollMarginTop: 8 }}>
        {showSidebar && (
          <aside className="srv-sidebar" aria-label="Filters">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 8px 8px' }}>
              <strong style={{ fontSize: 13, flex: 1 }}><i className="fas fa-sliders-h" style={{ color: 'var(--primary)' }} /> Filters</strong>
              {filtersOn && <button className="btn btn-outline btn-sm" style={{ padding: '1px 8px', fontSize: 11 }} onClick={clearFilters}>Clear all</button>}
              <button type="button" className="btn btn-outline btn-sm" style={{ padding: '1px 7px', fontSize: 11 }} onClick={() => setShowSidebar(false)} title="Hide filters — more room for the sheet">
                <i className="fas fa-angle-double-left" />
              </button>
            </div>
            <div style={{ padding: '0 8px 8px', position: 'relative' }}>
              <i className="fas fa-search" style={{ position: 'absolute', left: 18, top: 9, fontSize: 11, ...muted }} />
              <input className="form-input" placeholder="Name, code, dept, outlet" value={search} onChange={(e) => setSearch(e.target.value)}
                style={{ width: '100%', padding: '5px 8px 5px 28px', fontSize: 12 }} />
            </div>

            {sideSection('problems', 'Problems', filter !== 'all' ? 1 : 0, <>
              {sideRow({ key: 'any', radio: true, on: filter === 'all', label: 'Any', onClick: () => setFilter('all') })}
              {sideRow({ key: 'error', radio: true, on: filter === 'error', label: 'Errors — stop Finalize', count: poolCounts.error, dot: LEVEL_FG.error, onClick: () => setFilter('error') })}
              {sideRow({ key: 'warn', radio: true, on: filter === 'warn', label: 'Warnings', count: poolCounts.warn, dot: LEVEL_FG.warn, onClick: () => setFilter('warn') })}
              {Object.entries(ANOMALY_TYPES).filter(([code]) => poolCounts.byCode[code] || filter === code).map(([code, t]) => sideRow({
                key: code, radio: true, on: filter === code, label: t.label, count: poolCounts.byCode[code] || 0, dot: LEVEL_FG[t.level], onClick: () => setFilter(code),
              }))}
            </>)}

            {groups.map((g) => sideSection(g.id, g.label, g.items.filter((it) => quick.includes(it.id)).length, <>
              {g.exclusive && sideRow({
                key: 'any', radio: true, on: !g.items.some((it) => quick.includes(it.id)), label: 'Any',
                onClick: () => setQuick((cur) => cur.filter((id) => !g.items.some((it) => it.id === id))),
              })}
              {g.items.map((it) => sideRow({
                key: it.id, radio: g.exclusive, on: quick.includes(it.id), label: filterLabel(it.id, ctx), count: countOf(it.id),
                onClick: () => setQuick((cur) => toggleQuickFilter(cur, it.id)),
              }))}
              {g.id === 'days' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 64px', gap: 6, alignItems: 'center', padding: '6px 8px 2px', ...small }}>
                  <span>&quot;Low&quot; paid days: below</span>
                  <input className="form-input" type="number" min="0" step="0.5" value={lowPaid} onChange={(e) => setLowPaid(e.target.value)}
                    style={{ padding: '2px 6px', fontSize: 11 }} />
                  <span>&quot;Low&quot; present days: below</span>
                  <input className="form-input" type="number" min="0" step="0.5" value={lowPresent} onChange={(e) => setLowPresent(e.target.value)}
                    style={{ padding: '2px 6px', fontSize: 11 }} />
                </div>
              )}
            </>))}

            <div style={{ borderTop: '1px solid var(--border)', padding: '8px 8px 0', ...small }}>
              <strong>Filter any column:</strong> type under its name — numbers <code>&lt;20</code> <code>&gt;0</code> <code>10-20</code> <code>=0</code> <code>blank</code>;
              text: part of it, <code>=exact</code>, <code>!not</code>. Click a column name to sort.
            </div>
          </aside>
        )}

        <div className="srv-main">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            {!showSidebar && (
              <button className="btn btn-outline btn-sm" onClick={() => setShowSidebar(true)}>
                <i className="fas fa-sliders-h" /> Filters{pills.length ? ` (${pills.length})` : ''}
              </button>
            )}
            <div role="tablist" aria-label="Check view" style={{ display: 'inline-flex', flexWrap: 'wrap', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
              {CHECK_VIEWS.map((v, i) => {
                const on = view === v.id;
                return (
                  <button key={v.id} type="button" role="tab" aria-selected={on} title={v.hint} onClick={() => setView(v.id)}
                    style={{
                      padding: '5px 12px', fontSize: 12, border: 'none', borderLeft: i ? '1px solid var(--border)' : 'none', cursor: 'pointer',
                      background: on ? 'var(--primary)' : 'transparent', color: on ? '#fff' : 'var(--text)', fontWeight: on ? 600 : 400,
                    }}>
                    <i className={`fas ${v.icon}`} style={{ marginRight: 5, opacity: on ? 1 : 0.7 }} />{v.label}
                  </button>
                );
              })}
            </div>
            <button className={`btn btn-sm ${showColFilters ? 'btn-primary' : 'btn-outline'}`} style={{ marginLeft: 'auto' }} onClick={() => setShowColFilters((v) => !v)}
              title="A filter box under every column: <20, >0, 10-20, =0, blank, or text">
              <i className="fas fa-filter" /> Column filters
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '7px 10px', marginBottom: 8, borderRadius: 8, background: 'var(--bg)', fontSize: 12 }}>
            <span style={{ marginRight: 4 }}>
              Showing <strong>{shownActive.length}</strong> of {lines.length - inactiveAll} working
              {showInactive ? <> + <strong>{shownInactive.length}</strong> of {inactiveAll} inactive</> : ''}
            </span>
            {pills.map((pl) => (
              <span key={pl.id} style={{
                display: 'inline-flex', alignItems: 'center', gap: 2, padding: '2px 2px 2px 10px', borderRadius: 14, fontSize: 11, fontWeight: 600,
                background: pl.muted ? 'var(--surface)' : 'var(--primary-light)', color: pl.muted ? 'var(--text-secondary)' : 'var(--primary-dark)',
                border: `1px solid ${pl.muted ? 'var(--border)' : 'transparent'}`,
              }}>
                {pl.label}
                <button type="button" onClick={pl.remove} aria-label={`Remove ${pl.label}`} title="Remove"
                  style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'inherit', width: 20, height: 20, borderRadius: '50%', fontSize: 10 }}>
                  <i className="fas fa-times" />
                </button>
              </span>
            ))}
            {pills.length > 1 && (
              <button type="button" onClick={() => { clearFilters(); setSort(null); }}
                style={{ border: 'none', background: 'none', color: 'var(--primary)', cursor: 'pointer', fontSize: 12, textDecoration: 'underline' }}>
                Clear all
              </button>
            )}
            {filtersOn ? (
              <button className="btn btn-primary btn-sm" style={{ marginLeft: 'auto', padding: '3px 10px' }} onClick={downloadShown} disabled={busy || !visible.length}>
                <i className="fas fa-file-excel" /> Download these {visible.length}
              </button>
            ) : (
              <span style={{ ...muted, marginLeft: 'auto' }}>No filter — pick one on the left, or type under any column</span>
            )}
          </div>

      {renderGrid(shownActive, 'No working employees match these filters')}

      {/* User, 26 Nov 2026: inactive employees stay out of the sheet on screen
          until HR asks for them, in a list of their own. */}
      {inactiveAll > 0 && (
        <div style={{ marginTop: 14 }}>
          <button className={`btn btn-sm ${showInactive ? 'btn-primary' : 'btn-outline'}`} onClick={() => setShowInactive((v) => !v)}>
            <i className={`fas ${showInactive ? 'fa-eye-slash' : 'fa-user-slash'}`} />{' '}
            {showInactive ? 'Hide' : 'Show'} inactive employees ({inactiveAll})
            {inactiveErrors > 0 && <span style={{ color: showInactive ? undefined : 'var(--danger)' }}> · {inactiveErrors} with errors</span>}
          </button>
          {showInactive && (
            <div style={{ marginTop: 10, border: '1px solid var(--danger)', borderRadius: 8, padding: 10 }}>
              <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8, fontSize: 12 }}>
                <strong style={{ color: 'var(--danger)' }}><i className="fas fa-user-slash" /> Inactive employees · {monthText}</strong>
                <span style={muted}>Left or leaving this month, paid up to their last day. Processed in the same payroll as everyone else.</span>
                <span>{shownInactive.length} shown · net pay <strong>{fmt(sumOf(shownInactive, 'NET PAY'))}</strong></span>
              </div>
              {renderGrid(shownInactive, 'No inactive employees match these filters')}
            </div>
          )}
        </div>
      )}
        </div>
      </div>
      <div style={{ ...small, marginTop: 8 }}>
        Pick a check view (PF, ESIC, Days…) to see only the columns for that check; the badge by a name counts its problems in every column.
        Hover a column name for what it means, or a coloured cell for what looks wrong. Red stops Finalize; amber is a warning; blue is a note.
        The downloaded sheet has exactly these columns and figures.
      </div>
     </div>
    </Modal>
  );
}
