// Payroll Checker Pack (Raniwala Run Payroll › Salary Sheet review).
//
// Raniwala's payroll checker fills a 22-point checklist before the bank file is
// released (Dec 2026). The pack is one Excel with everything the checker looks
// at: a Summary (headcount bridge, outlet totals, gross check, PF / ESIC / TDS,
// bank file reconciliation), one tab per list to look through, a fixed random
// sample, and the sign-off sheet.
//
// Built from the same salary sheet lines as the review and the download, so
// the pack and the sheet can never disagree. checkerPackData() is pure (tested
// in tests/unit/checker-pack.test.mjs); buildCheckerWorkbook() lays it out.
//
// A line is the review's { id, name, leaver, record, emp, autoDays, hrDays }.

import { isRaniwalaFactoryOutlet } from './raniwalaPayroll.js';
import { netWithoutExtras, realAccount, isHdfcAccount, bankNameProblem } from './salarySheetReview.js';
import {
  ARREAR_PLUS_COL as ARREAR_PLUS, ARREAR_MINUS_COL as ARREAR_MINUS, TOTAL_EARNINGS_COL as TOTAL_EARNINGS,
  EARNED_GROSS_COL as EARNED_GROSS, REMARK_COL,
} from './raniwalaSheetFormulas.js';

export const SAMPLE_RATE = 0.15;
export const SAMPLE_MIN_PER_OUTLET = 2;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round2 = (n) => Math.round(n * 100) / 100;
const countText = (n) => `${n} ${n === 1 ? 'employee' : 'employees'}`;
const blank = (v) => String(v ?? '').trim() === '';
const pad2 = (n) => String(n).padStart(2, '0');

export { isHdfcAccount };

/** 'YYYY-MM-DD' → '5 Nov 2026'. */
export function shortDate(ds) {
  if (!ds) return '';
  const [y, m, d] = String(ds).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return String(ds);
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
}

/** Small stable hash (FNV-1a): the same month always picks the same sample. */
function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Random sample for the attendance check: `rate` of each outlet's employees,
 * at least `min` (or all of them when fewer). Seeded by the month, so the
 * maker and the checker get the same names however often it is downloaded.
 */
export function attendanceSample(lines, monthKey, { rate = SAMPLE_RATE, min = SAMPLE_MIN_PER_OUTLET } = {}) {
  const byOutlet = new Map();
  lines.forEach((l) => {
    const o = l.record.OUTLET || 'No outlet';
    if (!byOutlet.has(o)) byOutlet.set(o, []);
    byOutlet.get(o).push(l);
  });
  const picked = [];
  [...byOutlet.keys()].sort().forEach((o) => {
    const list = byOutlet.get(o);
    const take = Math.min(list.length, Math.max(min, Math.ceil(list.length * rate)));
    list.map((l) => ({ l, k: hash(`${monthKey}:${l.id}`) }))
      .sort((a, b) => a.k - b.k || String(a.l.id).localeCompare(String(b.l.id)))
      .slice(0, take)
      .forEach(({ l }) => picked.push(l));
  });
  return picked;
}

/**
 * Who goes in the bank file and who is left out, and why. `items` are
 * { id, code, name, outlet, bankName, bankAcc, ifsc, net }. Left out: no
 * account, net pay ₹0 or less, and no IFSC on an account outside HDFC (or of
 * an unknown bank) — an HDFC to HDFC transfer needs only the account number
 * (Nov 2026 data: 129 HDFC accounts have no IFSC on the record). HDFC
 * accounts first when asked (Raniwala, 29 Oct 2026), the order otherwise kept.
 */
export function bankPayout(items, { hdfcFirst = false } = {}) {
  const pay = [];
  const left = [];
  items.forEach((it) => {
    const net = num(it.net);
    const reason = !realAccount(it.bankAcc) ? 'No bank account'
      : blank(it.ifsc) && !isHdfcAccount(it) ? (bankNameProblem(it.bankName) ? 'No IFSC, bank not known' : 'No IFSC (not HDFC)')
        : net < 0 ? 'Negative net pay'
          : net === 0 ? 'Net pay ₹0'
            : null;
    if (reason) left.push({ ...it, reason });
    else pay.push(it);
  });
  const ordered = hdfcFirst
    ? pay.map((it, i) => ({ it, i })).sort((a, b) => Number(isHdfcAccount(b.it)) - Number(isHdfcAccount(a.it)) || a.i - b.i).map((x) => x.it)
    : pay;
  return {
    pay: ordered,
    left,
    count: ordered.length,
    total: ordered.reduce((t, it) => t + num(it.net), 0),
    leftTotal: left.reduce((t, it) => t + num(it.net), 0),
  };
}

/** A salary sheet line as a bank file item (bankPayout). */
export const bankItem = (l) => ({
  id: l.id,
  code: l.record['EMP CODE'] || '',
  name: l.record['EMPLOYEE NAME'] || l.name,
  outlet: l.record.OUTLET || '',
  bankName: l.record['BANK NAME'] || '',
  bankAcc: String(l.record['BANK ACCOUNT NO'] ?? '').trim(),
  ifsc: String(l.record.IFSC ?? '').trim(),
  net: num(l.record['NET PAY']),
});

const MONEY_TOTALS = [
  ['gross', 'GROSS SALARY'], ['earnedGross', EARNED_GROSS], ['overtime', 'OVERTIME'], ['arrearPlus', ARREAR_PLUS],
  ['earnings', TOTAL_EARNINGS], ['deductions', 'TOTAL DEDUCTIONS'], ['net', 'NET PAY'],
];
function totalsOf(label, list) {
  const t = { label, employees: list.length };
  MONEY_TOTALS.forEach(([k, col]) => { t[k] = round2(list.reduce((s, l) => s + num(l.record[col]), 0)); });
  return t;
}

/**
 * Headcount: last month + joiners − leavers = this month, every person who is
 * not simply on both sheets accounted for by name. Outlet-wise on the outlet
 * on the employee record now, so a transfer moves the person, not the count.
 */
export function headcountBridge({ lines, prev = {}, held = [], employeesById = {}, outletOf = () => '', monthStart, monthEnd }) {
  const cur = new Map(lines.map((l) => [String(l.id), l]));
  const prevIds = Object.keys(prev).map(String);
  const prevSet = new Set(prevIds);
  const heldSet = new Set(held.map((h) => String(h.id)));
  const people = [];
  const outletFor = (id, l) => l?.record.OUTLET || outletOf(id) || 'No outlet';

  lines.forEach((l) => {
    const id = String(l.id);
    if (prevSet.has(id)) return;
    const join = l.emp?.join_date || '';
    const joiner = !!join && join >= monthStart && join <= monthEnd;
    people.push({
      id, kind: joiner ? 'joiner' : 'added', outlet: outletFor(id, l),
      code: l.record['EMP CODE'] || '', name: l.record['EMPLOYEE NAME'] || l.name,
      why: joiner ? `Joined ${shortDate(join)}` : `Not on last month's sheet${join ? ` (joined ${shortDate(join)})` : ''} — check why`,
    });
  });
  prevIds.forEach((id) => {
    if (cur.has(id)) return;
    const emp = employeesById[id] || {};
    const p = prev[id] || {};
    const exit = emp.exit_date || '';
    // Run Payroll loads the active employees and those leaving this month or
    // later (listPayrollEmployees): one not loaded at all left before it.
    const known = !!employeesById[id];
    const kind = heldSet.has(id) ? 'held' : (exit && exit < monthStart) || !known ? 'left' : 'dropped';
    people.push({
      id, kind, outlet: outletFor(id, null),
      code: emp.employee_id || p.code || '', name: [emp.first_name, emp.middle_name, emp.last_name].filter(Boolean).join(' ') || p.name || '',
      why: kind === 'held' ? `Salary on hold${emp.withheld_reason ? `: ${emp.withheld_reason}` : ''}`
        : kind === 'left' ? (exit ? `Left — last day ${shortDate(exit)}` : 'Left before this month (no longer an active employee)')
          : `On last month's sheet, not on this one${exit ? ` (last day ${shortDate(exit)})` : ''} — check why`,
    });
  });

  const leaving = lines.filter((l) => l.leaver).map((l) => String(l.id));
  const row = (outlet) => {
    const mine = (p) => outlet == null || p.outlet === outlet;
    const count = (kind) => people.filter((p) => p.kind === kind && mine(p)).length;
    const lastMonth = prevIds.filter((id) => mine({ outlet: outletFor(id, cur.get(id)) })).length;
    const thisMonth = lines.filter((l) => mine({ outlet: outletFor(String(l.id), l) })).length;
    const r = {
      outlet: outlet ?? 'All', lastMonth, joiners: count('joiner'), added: count('added'),
      left: count('left'), held: count('held'), dropped: count('dropped'), thisMonth,
      leavingInMonth: leaving.filter((id) => mine({ outlet: outletFor(id, cur.get(id)) })).length,
    };
    r.balances = r.lastMonth + r.joiners + r.added - r.left - r.held - r.dropped === r.thisMonth;
    return r;
  };
  const outlets = [...new Set([...lines.map((l) => outletFor(String(l.id), l)), ...people.map((p) => p.outlet), ...prevIds.map((id) => outletFor(id, cur.get(id)))])]
    .sort((a, b) => Number(isRaniwalaFactoryOutlet(a)) - Number(isRaniwalaFactoryOutlet(b)) || a.localeCompare(b));
  return { rows: outlets.map(row), total: row(null), people };
}

/**
 * The month's figures in one short code (point 20, "checking the latest
 * version only"): every employee's net pay and bank account. The salary
 * sheet, the Checker Pack and the bank file of the same figures show the same
 * ID; any change to a net pay or an account gives a new one. `items` are
 * { id, net, bankAcc }.
 */
export function figuresId(items) {
  const text = (items || [])
    .map((it) => `${it.id}:${Math.round(num(it.net))}:${realAccount(it.bankAcc)}`)
    .sort()
    .join('|');
  const a = hash(`a|${text}`).toString(16).toUpperCase().padStart(8, '0');
  return `${a.slice(0, 4)}-${a.slice(4, 8)}`;
}
export const figuresIdOfLines = (lines) => figuresId(lines.map((l) => ({ id: l.id, net: l.record['NET PAY'], bankAcc: l.record['BANK ACCOUNT NO'] })));

// What a day status pays: 1, ½ or 0; null where it depends (leave, holiday, off).
const FULL_DAY = ['present', 'late', 'travel', 'show visit', 'comp off'];
const dayValue = (status) => {
  const t = String(status || '').trim().toLowerCase();
  if (!t || /absent|lwp|without pay|unpaid/.test(t)) return 0;
  if (FULL_DAY.includes(t)) return 1;
  if (t === 'half day') return 0.5;
  return null;
};
const GENERAL_REASON = /^(present|correction|corrected|ok|okay|done|update|updated|edit|change|changed|hr|na|n\/a|-|\.)$/i;
export const BULK_REASON_MIN = 10;

/**
 * HR's attendance corrections of the month (attendance_audit_log rows).
 * One reason given on the same day for BULK_REASON_MIN employees or more is a
 * bulk change (a holiday, a factory timing) — listed as one group, nothing
 * flagged; a general reason ("Present", "Correction") never makes one. A
 * one-off edit is worth a second look when it has no reason (or only the
 * status as the reason), turns an unpaid day (absent / no record) paid or a
 * half day full, or was made after the month ended.
 */
export function attendanceCorrections(rows = [], { monthEnd, who = () => ({}) } = {}) {
  const reasonText = (r) => String(r.reason || '').trim();
  const general = (r) => !reasonText(r) || GENERAL_REASON.test(reasonText(r)) || reasonText(r).toLowerCase() === String(r.new_status || '').trim().toLowerCase();
  const bulkKey = (r) => `${r.date}|${reasonText(r).toLowerCase()}`;
  const empsByKey = {};
  rows.forEach((r) => { if (!general(r)) (empsByKey[bulkKey(r)] = empsByKey[bulkKey(r)] || new Set()).add(r.profile_id); });
  const isBulk = (r) => !general(r) && empsByKey[bulkKey(r)].size >= BULK_REASON_MIN;
  const perEmp = {};
  rows.forEach((r) => { if (!isBulk(r)) perEmp[r.profile_id] = (perEmp[r.profile_id] || 0) + 1; });
  return rows
    .map((r) => {
      const oldS = r.old_status || '';
      const newS = r.new_status || '';
      const self = r.changed_by === r.profile_id;
      const bulk = isBulk(r);
      const reason = String(r.reason || '').trim();
      const before = dayValue(oldS);
      const after = dayValue(newS);
      const flags = bulk ? [] : [
        !reason ? 'No reason' : (general(r) ? 'Reason too general' : ''),
        before === 0 && after != null && after > 0 ? `Unpaid day made paid (${oldS || 'no record'} → ${newS})` : '',
        before === 0.5 && after === 1 ? `Half day made full (→ ${newS})` : '',
        r.created_at && monthEnd && String(r.created_at).slice(0, 10) > monthEnd ? 'Edited after month end' : '',
      ].filter(Boolean);
      const hours = (h) => (h == null || h === '' ? '' : ` (${Math.round(num(h) * 100) / 100} h)`);
      return {
        ...who(r.profile_id), profileId: r.profile_id, date: shortDate(r.date), dateKey: r.date,
        before: oldS ? `${oldS}${hours(r.old_hours)}` : '(no record)', after: `${newS}${hours(r.new_hours)}`,
        reason: r.reason || '', by: self ? `${r.changedByName || 'Employee'} (self, regularize)` : (r.changedByName || ''),
        when: r.created_at ? shortDate(String(r.created_at).slice(0, 10)) : '',
        bulk: bulk ? `Bulk — same reason for ${empsByKey[bulkKey(r)].size} employees that day` : '',
        empEdits: bulk ? '' : perEmp[r.profile_id], flags: flags.join('; '),
      };
    })
    .sort((a, b) => Number(!!a.bulk) - Number(!!b.bulk) || String(a.name).localeCompare(String(b.name)) || String(a.dateKey).localeCompare(String(b.dateKey)));
}

/** The corrections in short: counts, bulk groups, employees to look at. */
export function correctionsSummary(list) {
  const single = list.filter((c) => !c.bulk);
  const flagged = single.filter((c) => c.flags);
  const groups = {};
  list.filter((c) => c.bulk).forEach((c) => {
    const k = c.reason.trim().toLowerCase();
    groups[k] = groups[k] || { reason: c.reason.trim(), edits: 0, employees: new Set() };
    groups[k].edits += 1;
    groups[k].employees.add(c.profileId);
  });
  const byEmp = {};
  flagged.forEach((c) => {
    byEmp[c.profileId] = byEmp[c.profileId] || { name: c.name, code: c.code, n: 0 };
    byEmp[c.profileId].n += 1;
  });
  return {
    edits: list.length,
    employees: new Set(list.map((c) => c.profileId)).size,
    bulkEdits: list.length - single.length,
    bulk: Object.values(groups).map((g) => ({ reason: g.reason, edits: g.edits, employees: g.employees.size })).sort((a, b) => b.edits - a.edits),
    single: single.length,
    flagged: flagged.length,
    noReason: flagged.filter((c) => /No reason/.test(c.flags)).length,
    generalReason: flagged.filter((c) => /Reason too general/.test(c.flags)).length,
    unpaidToPaid: flagged.filter((c) => /Unpaid day made paid/.test(c.flags)).length,
    halfToFull: flagged.filter((c) => /Half day made full/.test(c.flags)).length,
    afterMonthEnd: flagged.filter((c) => /after month end/.test(c.flags)).length,
    manyEdits: Object.values(single.reduce((t, c) => ({ ...t, [c.profileId]: c }), {})).filter((c) => c.empEdits >= 5).length,
    toLook: Object.values(byEmp).sort((a, b) => b.n - a.n),
  };
}

/**
 * Everything the pack shows. `findings` is the review's reviewAnomalies()
 * result, `prev` last month's slips (prevSlipInfo), `held` the employees with
 * salary on hold ({ id, code, name, outlet, reason }). `ot` the Factory OT
 * sheet ({ lines: [{ id, code, name, outlet, hours, attHours, hrSet, perHour,
 * base, pay, bankName, bankAcc, ifsc, released }], releasedAt, changedSinceRelease }),
 * `corrections` the month's attendance_audit_log rows (with changedByName).
 */
export function checkerPackData({
  lines, findings = {}, prev = {}, held = [], employeesById = {}, outletOf = () => '',
  year, month, sampleRate = SAMPLE_RATE, sampleMin = SAMPLE_MIN_PER_OUTLET, labels = {},
  ot = null, corrections = [],
}) {
  const monthStart = `${year}-${pad2(month + 1)}-01`;
  const monthEnd = `${year}-${pad2(month + 1)}-${pad2(new Date(year, month + 1, 0).getDate())}`;
  const working = lines.filter((l) => !l.leaver);
  const inactive = lines.filter((l) => l.leaver);
  const who = (l) => ({ id: l.id, code: l.record['EMP CODE'] || '', name: l.record['EMPLOYEE NAME'] || l.name, outlet: l.record.OUTLET || '' });
  const codesOf = (l) => (findings[l.id] || []).map((f) => f.code);
  const finding = (l, code) => (findings[l.id] || []).find((f) => f.code === code);

  // 14 — totals by outlet: the working employees (the salary sheet), Office
  // (every outlet but Factory, the All Outlets sheet), then the inactive sheet.
  const outletNames = [...new Set(working.map((l) => l.record.OUTLET || 'No outlet'))]
    .sort((a, b) => Number(isRaniwalaFactoryOutlet(a)) - Number(isRaniwalaFactoryOutlet(b)) || a.localeCompare(b));
  const outletTotals = outletNames.map((o) => totalsOf(o, working.filter((l) => (l.record.OUTLET || 'No outlet') === o)));
  const office = working.filter((l) => !isRaniwalaFactoryOutlet(l.record.OUTLET));
  const factory = working.filter((l) => isRaniwalaFactoryOutlet(l.record.OUTLET));
  const totals = {
    outlets: outletTotals,
    office: totalsOf('Office — all outlets except Factory', office),
    factory: totalsOf('Factory — total', factory),
    working: totalsOf('Salary sheet — working employees', working),
    inactive: totalsOf('Inactive employees sheet', inactive),
    all: totalsOf('Grand total — both sheets', lines),
  };

  // 15 — the month's earnings against the master gross of the same people.
  const all = totals.all;
  const aboveGross = lines
    // Above by a rupee or more: a gross with paise rounds up by a few paise.
    .filter((l) => num(l.record[TOTAL_EARNINGS]) - num(l.record['GROSS SALARY']) >= 1 && num(l.record['GROSS SALARY']) > 1)
    .map((l) => ({
      ...who(l), gross: num(l.record['GROSS SALARY']), earnings: num(l.record[TOTAL_EARNINGS]),
      over: round2(num(l.record[TOTAL_EARNINGS]) - num(l.record['GROSS SALARY'])),
      overtime: num(l.record.OVERTIME), arrearPlus: num(l.record[ARREAR_PLUS]), remark: l.record['ARREAR REMARK'] || '',
    }));
  const grossCheck = {
    masterGross: all.gross, earnedGross: all.earnedGross, overtime: all.overtime, arrearPlus: all.arrearPlus,
    earnings: all.earnings, over: round2(all.earnings - all.gross), aboveGrossCount: aboveGross.length,
  };

  // 17 — PF, ESIC, TDS.
  const sumCol = (col, only) => lines.reduce((t, l) => t + (only && l.record[only] !== 'Y' ? 0 : num(l.record[col])), 0);
  const statutory = {
    pf: { employees: lines.filter((l) => l.record['PF (Y/N)'] === 'Y').length, wage: sumCol('PF WAGE', 'PF (Y/N)'), employee: sumCol('PF EMPLOYEE'), employer: sumCol('PF EMPLOYER') },
    esic: { employees: lines.filter((l) => l.record['ESIC (Y/N)'] === 'Y').length, wage: sumCol('ESIC WAGE', 'ESIC (Y/N)'), employee: sumCol('ESIC EMPLOYEE'), employer: sumCol('ESIC EMPLOYER') },
    tds: { employees: lines.filter((l) => num(l.record.TDS) > 0).length, amount: sumCol('TDS') },
    notAddingUp: lines.filter((l) => codesOf(l).includes('mismatch')).length,
  };

  // 5, 21 — the bank file and what it leaves out.
  const bank = bankPayout(lines.map(bankItem), { hdfcFirst: true });
  bank.netTotal = all.net;
  bank.netCount = lines.length;
  bank.balances = Math.abs(bank.total + bank.leftTotal - all.net) < 0.5 && bank.count + bank.left.length === lines.length;

  // 1 — headcount bridge.
  const headcount = headcountBridge({ lines, prev, held, employeesById, outletOf, monthStart, monthEnd });

  const lists = {
    // 3, 6
    joiners: lines.filter((l) => {
      const j = l.emp?.join_date;
      return j && j >= monthStart && j <= monthEnd;
    }).map((l) => ({ ...who(l), joinDate: shortDate(l.emp.join_date), paidDays: num(l.record['PAID DAYS']), net: num(l.record['NET PAY']) })),
    // 6, 7
    leavers: inactive.map((l) => ({
      ...who(l), joinDate: shortDate(l.emp?.join_date), lastDay: shortDate(l.emp?.exit_date),
      paidDays: num(l.record['PAID DAYS']), net: num(l.record['NET PAY']), advanceBalance: num(l.record['ADVANCE BALANCE']),
      fnf: 'Full and final pending — settle outside this payroll',
    })),
    // 1 — everyone who is not simply on both months' sheets.
    headcountChanges: headcount.people,
    // 11
    held,
    // 5
    bankLeftOut: bank.left,
    // 4
    bankChanged: lines.filter((l) => codesOf(l).includes('bank-changed')).map((l) => ({
      ...who(l), wasAcc: prev[l.id]?.bankAcc || '', wasIfsc: prev[l.id]?.ifsc || '',
      nowAcc: l.record['BANK ACCOUNT NO'] || '', nowIfsc: l.record.IFSC || '', nowBank: l.record['BANK NAME'] || '',
    })),
    // 2
    duplicates: lines.filter((l) => codesOf(l).some((c) => c === 'dup-bank' || c === 'dup-code' || c === 'dup-name'))
      .map((l) => ({
        ...who(l), account: l.record['BANK ACCOUNT NO'] || '',
        what: (findings[l.id] || []).filter((f) => ['dup-bank', 'dup-code', 'dup-name'].includes(f.code)).map((f) => f.text).join('; '),
      })),
    // 18
    noUanEsic: lines.filter((l) => (l.record['PF (Y/N)'] === 'Y' && blank(l.record.UAN)) || (l.record['ESIC (Y/N)'] === 'Y' && blank(l.record['ESIC NO'])))
      .map((l) => ({
        ...who(l), pf: l.record['PF (Y/N)'], uan: l.record.UAN || '', esic: l.record['ESIC (Y/N)'], esicNo: l.record['ESIC NO'] || '',
        remark: l.record[REMARK_COL] || '',
      })),
    // 12
    netChange: lines.filter((l) => codesOf(l).includes('net-jump')).map((l) => {
      const was = prev[l.id] || {};
      const base = netWithoutExtras(l.record);
      return {
        ...who(l), lastNet: num(was.net), net: num(l.record['NET PAY']),
        change: num(was.base) ? Math.round(((base - num(was.base)) / num(was.base)) * 100) : 0,
        paidDays: num(l.record['PAID DAYS']), overtime: num(l.record.OVERTIME), arrearPlus: num(l.record[ARREAR_PLUS]),
        arrearMinus: num(l.record[ARREAR_MINUS]), remark: l.record['ARREAR REMARK'] || '',
      };
    }),
    // 15
    aboveGross,
    // 8, 9 — the paid days HR typed (saved for the month, processed or not)
    // against what attendance gives. `days` = { hr, auto } on the line.
    hrDays: lines.filter((l) => l.days && l.days.hr != null && l.days.auto != null && num(l.days.hr) !== num(l.days.auto))
      .map((l) => ({
        ...who(l), autoDays: num(l.days.auto), hrDays: num(l.days.hr), diff: round2(num(l.days.hr) - num(l.days.auto)),
        present: l.record['PRESENT DAYS'] ?? '', paidDays: num(l.record['PAID DAYS']),
      })),
    // 10
    otArrears: lines.filter((l) => num(l.record.OVERTIME) > 0 || num(l.record[ARREAR_PLUS]) > 0 || num(l.record[ARREAR_MINUS]) > 0)
      .map((l) => ({
        ...who(l), overtime: num(l.record.OVERTIME), arrearPlus: num(l.record[ARREAR_PLUS]), arrearMinus: num(l.record[ARREAR_MINUS]),
        remark: l.record['ARREAR REMARK'] || '',
      })),
    // 19
    advances: lines.filter((l) => num(l.record['ADVANCE OPENING']) > 0 || num(l.record['ADVANCE DEDUCTED']) > 0 || num(l.record['ADVANCE BALANCE']) > 0)
      .map((l) => {
        const opening = num(l.record['ADVANCE OPENING']);
        const deducted = num(l.record['ADVANCE DEDUCTED']);
        const balance = num(l.record['ADVANCE BALANCE']);
        const was = prev[l.id];
        const added = was ? Math.max(0, opening - num(was.advanceBalance)) : null;
        const short = finding(l, 'shortfall');
        const flags = [
          added > 0 ? 'New advance this month' : '',
          deducted > 0 && balance === 0 ? 'Last EMI' : '',
          short && /advance/i.test(short.text) ? 'Not fully deducted' : '',
          opening > 0 && deducted === 0 ? 'No EMI this month' : '',
        ].filter(Boolean).join('; ');
        return { ...who(l), lastClosing: was ? num(was.advanceBalance) : '', added: added ?? '', opening, deducted, balance, flags };
      }),
    // 8
    sample: attendanceSample(working, `${year}-${pad2(month + 1)}`, { rate: sampleRate, min: sampleMin }).map((l) => ({
      ...who(l), monthDays: num(l.record['MONTH DAYS']), present: l.record['PRESENT DAYS'] ?? '', late: num(l.record['LATE DEDUCTION DAYS']),
      paidDays: num(l.record['PAID DAYS']), net: num(l.record['NET PAY']),
    })),
    // 13, 16 — every finding of the review.
    findings: lines.flatMap((l) => (findings[l.id] || []).map((f) => ({
      ...who(l), level: f.level === 'error' ? 'Error' : f.level === 'warn' ? 'Warning' : 'Note', problem: labels[f.code] || f.code, column: f.key, detail: f.text,
    }))).sort((a, b) => ['Error', 'Warning', 'Note'].indexOf(a.level) - ['Error', 'Warning', 'Note'].indexOf(b.level)),
  };

  // 10, 21 — Factory OT (from Oct 2026 on its own sheet, paid apart from the salary).
  const otLines = (ot?.lines || []).map((o) => ({
    ...o, hrHours: o.hrSet ? num(o.hours) : '', attHours: num(o.attHours),
    released: o.released == null ? '' : num(o.released), releasedDiff: o.released == null ? '' : round2(num(o.pay) - num(o.released)),
  }));
  const otBank = bankPayout(otLines.map((o) => ({ ...o, net: o.pay })));
  const factoryOt = ot ? {
    employees: otLines.length,
    hours: round2(otLines.reduce((t, o) => t + num(o.hours), 0)),
    amount: round2(otLines.reduce((t, o) => t + num(o.pay), 0)),
    hrSet: otLines.filter((o) => o.hrSet).length,
    releasedAt: ot.releasedAt || null,
    changedSinceRelease: num(ot.changedSinceRelease),
    payable: otBank.count, payableAmount: otBank.total, leftOut: otBank.left,
  } : null;
  lists.factoryOt = otLines;

  // 9 — attendance corrections.
  const lineById = Object.fromEntries(lines.map((l) => [String(l.id), l]));
  const whoById = (id) => {
    const l = lineById[String(id)];
    if (l) return who(l);
    const e = employeesById[id] || {};
    return { id, code: e.employee_id || '', name: [e.first_name, e.middle_name, e.last_name].filter(Boolean).join(' '), outlet: outletOf(id) || '' };
  };
  lists.corrections = attendanceCorrections(corrections, { monthEnd, who: whoById });
  const correctionSummary = correctionsSummary(lists.corrections);


  const levelCount = (lv) => lines.filter((l) => (findings[l.id] || []).some((f) => f.level === lv)).length;
  return {
    monthStart, monthEnd, totals, grossCheck, statutory, bank, headcount, lists, factoryOt, correctionSummary,
    figuresId: figuresIdOfLines(lines),
    findingCounts: { errors: levelCount('error'), warnings: levelCount('warn') },
  };
}

const rupeeText = (n) => `₹${Math.round(num(n)).toLocaleString('en-IN')}`;
const tag = (l) => `${l.record['EMPLOYEE NAME'] || l.name}${l.record['EMP CODE'] ? ` (${l.record['EMP CODE']})` : ''}`;

/** Lines grouped by a key, only the groups with more than one line. */
function repeatedGroups(lines, keyOf) {
  const by = new Map();
  lines.forEach((l) => {
    const k = keyOf(l);
    if (!k) return;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(l);
  });
  return [...by.values()].filter((g) => g.length > 1);
}

/**
 * What the payroll checker should look at, for the panel at the top of the
 * salary sheet review: the bank file in one line, then each problem with the
 * people it is about. `filter` is the review's problem filter that lists them.
 * Only problems that are there this month (the bank file line always).
 */
export function checkerHighlights(lines, findings = {}, { ot = null, corrections = null, monthEnd = '' } = {}) {
  const has = (code) => lines.filter((l) => (findings[l.id] || []).some((f) => f.code === code));
  const items = [];
  const textOf = (l, code) => (findings[l.id] || []).filter((f) => (code ? f.code === code : f.level === 'error')).map((f) => f.text).join('; ');
  const bank = bankPayout(lines.map(bankItem));
  items.push({
    id: 'bank-file', filter: null, tone: bank.left.length ? 'warn' : 'ok', count: bank.count,
    title: `Bank file: ${countText(bank.count)}, ${rupeeText(bank.total)}`,
    detail: bank.left.length
      ? `${countText(bank.left.length)} left out (${rupeeText(bank.leftTotal)}) — ${Object.entries(bank.left.reduce((t, x) => ({ ...t, [x.reason]: (t[x.reason] || 0) + 1 }), {}))
        .sort((x, y) => y[1] - x[1]).map(([why, n]) => `${n} ${why}`).join(' · ')}`
      : 'Everyone on the sheet is in the bank file',
    names: [],
  });

  const errors = lines.filter((l) => (findings[l.id] || []).some((f) => f.level === 'error'));
  if (errors.length) {
    items.push({
      id: 'errors', filter: 'error', tone: 'bad', count: errors.length, of: errors,
      title: 'Errors in the pay', detail: 'Correct these before Finalize (on a final sheet: Reopen, correct, finalize again)', names: errors.map((l) => `${tag(l)}: ${textOf(l)}`),
    });
  }
  const noAtt = has('no-attendance');
  if (noAtt.length) {
    items.push({
      id: 'no-attendance', filter: 'no-attendance', tone: 'bad', count: noAtt.length, of: noAtt,
      title: 'Paid without attendance', detail: 'Paid days but no day attended — long absence / absconding? Hold the salary if so',
      names: noAtt.map((l) => `${tag(l)}: ${l.record['PAID DAYS']} paid days`),
    });
  }
  const zeroNet = has('zero-net');
  if (zeroNet.length) {
    items.push({
      id: 'zero-net', filter: 'zero-net', tone: 'warn', count: zeroNet.length, of: zeroNet,
      title: 'Net pay ₹0', detail: 'Paid days but nothing to pay — deductions take it all', names: zeroNet.map(tag),
    });
  }

  const sharedAcc = repeatedGroups(has('dup-bank'), (l) => realAccount(l.record['BANK ACCOUNT NO']));
  if (sharedAcc.length) {
    items.push({
      of: sharedAcc.flat(), id: 'dup-bank', filter: 'dup-bank', tone: 'bad', count: sharedAcc.reduce((t, g) => t + g.length, 0),
      title: 'Same bank account', detail: 'Two employees paid into one account — confirm before the bank upload',
      names: sharedAcc.map((g) => `${g.map(tag).join(' & ')} — a/c ${g[0].record['BANK ACCOUNT NO']}`),
    });
  }
  const sameCode = repeatedGroups(has('dup-code'), (l) => String(l.record['EMP CODE'] ?? '').trim().toUpperCase());
  if (sameCode.length) {
    items.push({
      of: sameCode.flat(), id: 'dup-code', filter: 'dup-code', tone: 'bad', count: sameCode.reduce((t, g) => t + g.length, 0),
      title: 'Employee code repeated', detail: 'One code on two employees',
      names: sameCode.map((g) => `${g[0].record['EMP CODE']}: ${g.map((l) => l.record['EMPLOYEE NAME'] || l.name).join(' & ')}`),
    });
  }
  const sameName = repeatedGroups(has('dup-name'), (l) => String(l.record['EMPLOYEE NAME'] ?? l.name).trim().replace(/\s+/g, ' ').toLowerCase());
  if (sameName.length) {
    items.push({
      of: sameName.flat(), id: 'dup-name', filter: 'dup-name', tone: 'warn', count: sameName.reduce((t, g) => t + g.length, 0),
      title: 'Same name twice', detail: 'Check they are different people, not one person paid twice',
      names: sameName.map((g) => `${g[0].record['EMPLOYEE NAME'] || g[0].name} — codes ${g.map((l) => l.record['EMP CODE'] || '?').join(', ')}`),
    });
  }
  const noBank = has('no-bank');
  if (noBank.length) {
    items.push({
      of: noBank, id: 'no-bank', filter: 'no-bank', tone: 'bad', count: noBank.length,
      title: 'No bank account', detail: 'Not paid until the account is added', names: noBank.map(tag),
    });
  }
  const noIfsc = has('no-ifsc');
  if (noIfsc.length) {
    const hdfc = noIfsc.filter((l) => isHdfcAccount({ bankName: l.record['BANK NAME'], ifsc: l.record.IFSC })).length;
    items.push({
      of: noIfsc, id: 'no-ifsc', filter: 'no-ifsc', tone: noIfsc.length > hdfc ? 'bad' : 'warn', count: noIfsc.length,
      title: 'No IFSC',
      detail: `${hdfc} HDFC (paid on the account number alone)${noIfsc.length > hdfc ? `, ${noIfsc.length - hdfc} other banks left out of the bank file` : ''} — fill the IFSC on the employee record`,
      names: noIfsc.filter((l) => !isHdfcAccount({ bankName: l.record['BANK NAME'], ifsc: l.record.IFSC })).map(tag),
    });
  }
  const badName = has('bad-bank-name');
  if (badName.length) {
    const blankName = badName.filter((l) => blank(l.record['BANK NAME'])).length;
    const odd = badName.filter((l) => !blank(l.record['BANK NAME']));
    items.push({
      of: badName, id: 'bad-bank-name', filter: 'bad-bank-name', tone: 'warn', count: badName.length,
      title: 'Bank name missing or wrong',
      detail: [blankName && `${blankName} blank`, odd.length && `${odd.length} with an IFSC or a number in the name`].filter(Boolean).join(', '),
      names: odd.map((l) => `${tag(l)}: "${l.record['BANK NAME']}"`),
    });
  }
  const changed = has('bank-changed');
  if (changed.length) {
    items.push({
      of: changed, id: 'bank-changed', filter: 'bank-changed', tone: 'warn', count: changed.length,
      title: 'Bank changed since last month', detail: 'Check each against the proof', names: changed.map(tag),
    });
  }
  const jump = has('net-jump');
  if (jump.length) {
    items.push({
      of: jump, id: 'net-jump', filter: 'net-jump', tone: 'warn', count: jump.length,
      title: 'Net pay changed more than 10%', detail: 'Each needs a reason (Checker Pack › Net pay change)', names: [],
    });
  }
  const noNumber = lines.filter((l) => (findings[l.id] || []).some((f) => f.code === 'no-uan' || f.code === 'no-esic-no'));
  if (noNumber.length) {
    items.push({
      of: noNumber, id: 'no-number', filter: has('no-uan').length >= has('no-esic-no').length ? 'no-uan' : 'no-esic-no', tone: 'info', count: noNumber.length,
      title: 'UAN / ESIC no. yet to be generated', detail: 'Marked in the PAYROLL REMARK column', names: [],
    });
  }

  if (ot && ot.lines?.length) {
    const hours = round2(ot.lines.reduce((t, o) => t + num(o.hours), 0));
    const amount = ot.lines.reduce((t, o) => t + num(o.pay), 0);
    const hrSet = ot.lines.filter((o) => o.hrSet);
    const unpaid = bankPayout(ot.lines.map((o) => ({ ...o, net: o.pay }))).left;
    items.push({
      id: 'factory-ot', filter: null, tone: !ot.releasedAt || num(ot.changedSinceRelease) || unpaid.length ? 'warn' : 'info', count: ot.lines.length,
      title: `Factory OT: ${countText(ot.lines.length)}, ${hours} h, ${rupeeText(amount)}`,
      detail: [
        'Paid apart from the salary bank file',
        ot.releasedAt ? (num(ot.changedSinceRelease) ? `released, ${ot.changedSinceRelease} changed since` : 'released to employees') : 'not released yet',
        hrSet.length ? `${hrSet.length} with hours set by HR — check the approval` : 'all hours from attendance',
        unpaid.length ? `${unpaid.length} without usable bank details` : '',
      ].filter(Boolean).join(' · '),
      names: hrSet.map((o) => `${o.name}${o.code ? ` (${o.code})` : ''}: ${o.hours} h set by HR, attendance ${round2(num(o.attHours))} h`),
    });
  }
  if (corrections) {
    const list = attendanceCorrections(corrections, { monthEnd, who: (id) => {
      const l = lines.find((x) => String(x.id) === String(id));
      return l ? { name: l.record['EMPLOYEE NAME'] || l.name, code: l.record['EMP CODE'] || '' } : { name: '', code: '' };
    } });
    if (list.length) {
      const c = correctionsSummary(list);
      const parts = [
        c.unpaidToPaid ? `${c.unpaidToPaid} unpaid days made paid` : '',
        c.halfToFull ? `${c.halfToFull} half days made full` : '',
        c.noReason ? `${c.noReason} without a reason` : '',
        c.generalReason ? `${c.generalReason} with a general reason` : '',
        c.afterMonthEnd ? `${c.afterMonthEnd} after month end` : '',
      ].filter(Boolean);
      items.push({
        id: 'corrections', filter: null, tone: c.flagged ? 'warn' : 'info', count: c.flagged,
        title: `Attendance corrections to look at`,
        detail: `${c.edits} corrections, ${countText(c.employees)}${c.bulkEdits ? ` (${c.bulkEdits} bulk: ${c.bulk.map((g) => `"${g.reason.slice(0, 40)}"`).join(', ')})` : ''}. ${c.flagged ? `One-off: ${parts.join(' · ')}` : 'No one-off correction to look at'} — Checker Pack › Attendance corrections`,
        names: c.toLook.map((e) => `${e.name || 'Unknown'}${e.code ? ` (${e.code})` : ''}: ${e.n}`),
      });
    }
  }

  return items.map(({ of, ...it }) => ({ ...it, inactive: (of || []).filter((l) => l.leaver).length }));
}

/** The 22 points of Raniwala's checklist and where the pack answers each. */
export const CHECKLIST = [
  ['A. Master data & ghost-employee control', null],
  [1, 'Headcount = last month + joiners − leavers (outlet-wise and factory)', 'Summary › Headcount; Headcount changes'],
  [2, 'No duplicate code, name or bank account; no two employees paid into one account', 'Duplicates'],
  [3, 'Every new joiner verified (documents + physical presence) before first salary', 'Joiners'],
  [4, 'Every bank detail changed this month checked one by one against proof', 'Bank changed'],
  [5, 'Employees with blank bank details listed separately — not paid until corrected', 'Not in bank file'],
  ['B. Joiners, leavers & full and final', null],
  [6, 'Joiners and leavers re-verified against HR lists; dates and names correct', 'Joiners; Leavers'],
  [7, 'Leavers highlighted — full and final, notice pay / recovery, excluded from regular payment where applicable', 'Leavers'],
  ['C. Attendance & approvals', null],
  [8, 'Sample of 10%–20% employees: present / paid days match attendance', 'Attendance sample; Paid days by HR'],
  [9, 'Attendance corrections and beyond-policy payments approved; no abnormal pattern', 'Summary › Attendance corrections; Attendance corrections; Paid days by HR'],
  [10, 'Overtime and arrears / incentives checked against approval', 'Summary › Factory OT; Factory OT; OT & arrears'],
  [11, 'Long absence / absconding on hold and out of the bank file', 'On hold'],
  ['D. Formulas, totals & variance', null],
  [12, 'Net pay moved more than ±10% vs last month has a reason', 'Net pay change'],
  [13, 'Formulas checked — no hard-typed figures, no broken formulas, ranges cover all rows', 'All findings (lines that do not add up)'],
  [14, 'Totals in every sheet (each outlet, factory, summary) match the master salary sheet', 'Summary › Totals by outlet'],
  [15, 'Gross of the month does not exceed the master gross unless arrears / OT explain it', 'Summary › Gross check; Above master gross'],
  [16, 'Earnings − deductions = net pay for all rows', 'All findings (lines that do not add up)'],
  [17, 'PF, ESIC and TDS totals reconcile to gross', 'Summary › PF, ESIC, TDS'],
  [18, "Employees without UAN / ESIC no. marked 'yet to be generated' in remarks", 'No UAN-ESIC no.; salary sheet PAYROLL REMARK'],
  [19, 'Advance balances agree with the accounts loan register (new additions, last EMI)', 'Advances'],
  ['E. Final release', null],
  [20, 'Checking the latest version only', 'Figures ID at the top of every tab = the ID on the salary sheet and the bank file'],
  [21, 'Bank upload file total and count = approved net pay and headcount', 'Summary › Bank file; Summary › Factory OT (paid apart)'],
  [22, 'Approval recorded (name, date, sign / email) before bank upload', 'This sheet'],
];

// ─── Excel ──────────────────────────────────────────────────────────────────

const MONEY_FMT = '#,##0;[Red]-#,##0';
const HEAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
const BAND_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } };
const CHECK_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
const BAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFCE4E4' } };
const GOOD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2EFDA' } };
const THIN = { style: 'thin', color: { argb: 'FFBFBFBF' } };
const BOX = { top: THIN, left: THIN, bottom: THIN, right: THIN };

/** Title and version stamp: the first two rows of every tab. */
function stampRows(ws, title, meta, width) {
  ws.mergeCells(1, 1, 1, Math.max(width, 6));
  ws.getCell(1, 1).value = `${meta.company} — Payroll Checker Pack — ${meta.monthText} — ${title}`;
  ws.getCell(1, 1).font = { bold: true, size: 13, color: { argb: 'FF1F3864' } };
  ws.mergeCells(2, 1, 2, Math.max(width, 6));
  ws.getCell(2, 1).value = meta.figuresId ? `Figures ID ${meta.figuresId} · ${meta.stamp}` : meta.stamp;
  ws.getCell(2, 1).font = { italic: true, size: 10, color: { argb: meta.final ? 'FF375623' : 'FFC00000' } };
}

function headerCells(row, labels) {
  labels.forEach((label, j) => {
    const c = row.getCell(j + 1);
    c.value = label;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = HEAD_FILL;
    c.border = BOX;
    c.alignment = { wrapText: true, vertical: 'middle' };
  });
  row.height = 30;
}

/**
 * One list tab: stamp, a line on what to check, then the table. Columns are
 * { key, label, money?, width?, check? } — `check` columns are left empty for
 * the checker (shaded yellow).
 */
function listSheet(wb, name, meta, { title, intro, columns, rows }) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 4 }] });
  stampRows(ws, title, meta, columns.length);
  ws.mergeCells(3, 1, 3, Math.max(columns.length, 6));
  ws.getCell(3, 1).value = rows.length ? intro : `${intro} — none this month.`;
  ws.getCell(3, 1).alignment = { wrapText: true };
  ws.getRow(3).height = 30;
  headerCells(ws.getRow(4), ['#', ...columns.map((c) => c.label)]);
  ws.columns = [{ width: 5 }, ...columns.map((c) => ({ width: c.width || (c.money ? 13 : 16) }))];
  rows.forEach((r, i) => {
    const row = ws.getRow(5 + i);
    row.getCell(1).value = i + 1;
    row.getCell(1).border = BOX;
    columns.forEach((c, j) => {
      const cell = row.getCell(j + 2);
      cell.value = c.check ? '' : (r[c.key] ?? '');
      cell.border = BOX;
      if (c.money) cell.numFmt = MONEY_FMT;
      if (c.check) cell.fill = CHECK_FILL;
      if (c.wrap) cell.alignment = { wrapText: true, vertical: 'top' };
    });
  });
  if (rows.length) {
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rows.length, column: columns.length + 1 } };
    const moneyCols = columns.map((c, j) => (c.money ? j : -1)).filter((j) => j >= 0);
    if (moneyCols.length) {
      const t = ws.getRow(6 + rows.length);
      t.getCell(1).value = 'Total';
      t.getCell(1).font = { bold: true };
      moneyCols.forEach((j) => {
        const c = t.getCell(j + 2);
        c.value = rows.reduce((s, r) => s + num(r[columns[j].key]), 0);
        c.numFmt = MONEY_FMT;
        c.font = { bold: true };
      });
    }
  }
  return ws;
}

const WHO = [
  { key: 'code', label: 'Emp code', width: 11 },
  { key: 'name', label: 'Employee name', width: 24 },
  { key: 'outlet', label: 'Outlet', width: 18 },
];
const CHECKED = { key: 'checked', label: 'Checked (Y/N)', check: true, width: 10 };
const REMARK = { key: 'checkerRemark', label: 'Checker remark', check: true, width: 28 };

/** Summary tab: a block per check, each with its own small table. */
function summarySheet(wb, data, meta) {
  const ws = wb.addWorksheet('Summary');
  const W = 10;
  stampRows(ws, 'Summary', meta, W);
  ws.columns = [{ width: 40 }, ...Array.from({ length: W - 1 }, () => ({ width: 14 }))];
  let r = 4;
  const block = (heading) => {
    ws.mergeCells(r, 1, r, W);
    const c = ws.getCell(r, 1);
    c.value = heading;
    c.font = { bold: true, size: 12 };
    c.fill = BAND_FILL;
    r += 1;
  };
  const table = (labels, rows, { money = [], status = null } = {}) => {
    headerCells(ws.getRow(r), labels);
    r += 1;
    rows.forEach((vals) => {
      const row = ws.getRow(r);
      vals.forEach((v, j) => {
        const c = row.getCell(j + 1);
        c.value = v;
        c.border = BOX;
        if (money.includes(j)) c.numFmt = MONEY_FMT;
      });
      if (status) {
        const ok = status(vals);
        if (ok != null) {
          const c = row.getCell(labels.length);
          c.fill = ok ? GOOD_FILL : BAD_FILL;
          c.font = { bold: true };
        }
      }
      r += 1;
    });
    r += 1;
  };
  const line = (label, value, { money: isMoney = true, ok = null, note = '' } = {}) => {
    const row = ws.getRow(r);
    row.getCell(1).value = label;
    row.getCell(1).border = BOX;
    const c = row.getCell(2);
    c.value = value;
    c.border = BOX;
    if (isMoney && typeof value === 'number') c.numFmt = MONEY_FMT;
    if (ok != null) { c.fill = ok ? GOOD_FILL : BAD_FILL; c.font = { bold: true }; }
    if (note) {
      ws.mergeCells(r, 3, r, W);
      row.getCell(3).value = note;
      row.getCell(3).font = { italic: true, color: { argb: 'FF595959' } };
    }
    r += 1;
  };

  const fc = data.findingCounts;
  block('Review findings');
  line('Employees with an error (stops Finalize)', fc.errors, { money: false, ok: fc.errors === 0 });
  line('Employees with a warning', fc.warnings, { money: false, note: 'Every finding is on the All findings tab.' });
  r += 1;

  const h = data.headcount;
  block('1 · Headcount: last month + joiners − leavers = this month');
  table(
    ['Outlet (as on the employee record now)', 'Last month', '+ Joiners', '+ Other additions', '− Left', '− On hold', '− Other drops', '= This month', 'Leaving this month (paid)', 'Balances'],
    [...h.rows, h.total].map((x) => [x.outlet === 'All' ? 'ALL OUTLETS' : x.outlet, x.lastMonth, x.joiners, x.added, x.left, x.held, x.dropped, x.thisMonth, x.leavingInMonth, x.balances ? 'Yes' : 'NO']),
    { status: (vals) => vals[9] === 'Yes' },
  );

  const t = data.totals;
  block('14 · Totals by outlet (must equal the salary sheet totals)');
  const tRow = (x) => [x.label, x.employees, x.gross, x.earnedGross, x.overtime, x.arrearPlus, x.earnings, x.deductions, x.net];
  table(
    ['Outlet / sheet', 'Employees', 'Master gross', 'Earned gross', 'Overtime', 'Arrear / incentive (+)', 'Total earnings', 'Total deductions', 'Net pay'],
    [...t.outlets.map(tRow), tRow(t.office), tRow(t.factory), tRow(t.working), tRow(t.inactive), tRow(t.all)],
    { money: [2, 3, 4, 5, 6, 7, 8] },
  );

  const g = data.grossCheck;
  block('15 · Gross of the month against the master gross');
  line('Master gross of these employees (full month)', g.masterGross);
  line('Earned gross (after days not paid)', g.earnedGross);
  line('+ Overtime', g.overtime);
  line('+ Arrears / incentives', g.arrearPlus);
  line('= Total earnings', g.earnings);
  line('Total earnings above master gross by', Math.max(0, g.over), {
    ok: g.over <= 0,
    note: g.over > 0 ? 'Must be explained by approved OT / arrears — see the Above master gross tab.' : 'Within the master gross.',
  });
  line('Employees earning above their own master gross', g.aboveGrossCount, { money: false, note: 'Listed on the Above master gross tab.' });
  r += 1;

  const s = data.statutory;
  block('17 · PF, ESIC and TDS');
  table(
    ['', 'Employees', 'Wage', 'Employee share', 'Employer share'],
    [
      ['PF', s.pf.employees, s.pf.wage, s.pf.employee, s.pf.employer],
      ['ESIC', s.esic.employees, s.esic.wage, s.esic.employee, s.esic.employer],
      ['TDS', s.tds.employees, '', s.tds.amount, ''],
    ],
    { money: [2, 3, 4] },
  );
  line('Lines where PF / ESIC / totals do not add up', s.notAddingUp, { money: false, ok: s.notAddingUp === 0 });
  r += 1;

  const c = data.correctionSummary;
  block('9 · Attendance corrections this month');
  line('Corrections (HR edits and employee regularizations)', c.edits, { money: false, note: `${countText(c.employees)} — every one on the Attendance corrections tab` });
  c.bulk.forEach((g) => line(`Bulk: "${g.reason}"`, g.edits, { money: false, note: `${countText(g.employees)} — check it was approved once` }));
  line('One-off corrections', c.single, { money: false });
  line('To look at', c.flagged, { money: false, note: 'The "Look at" column of the tab', ok: c.flagged === 0 });
  line('  Without a reason', c.noReason, { money: false, ok: c.noReason === 0 });
  line('  Reason too general ("Present", "Correction")', c.generalReason, { money: false });
  line('  Unpaid day (absent / no record) made paid', c.unpaidToPaid, { money: false, note: 'Each needs approval from the authorised person' });
  line('  Half day made a full day', c.halfToFull, { money: false });
  line('  Edited after the month ended', c.afterMonthEnd, { money: false });
  line('Employees with 5 or more one-off corrections', c.manyEdits, { money: false, note: 'Look for an abnormal pattern' });
  r += 1;

  const ot = data.factoryOt;
  if (ot) {
    block('10 · Factory OT — paid apart from the monthly salary (not in the salary bank file)');
    line('Employees with OT', ot.employees, { money: false });
    line('OT hours', ot.hours, { money: false });
    line('OT amount', ot.amount);
    line('Hours set by HR (not from attendance)', ot.hrSet, { money: false, note: 'Check each against the OT approval — see the Factory OT tab' });
    line('Released to employees', ot.releasedAt ? `Yes — ${shortDate(String(ot.releasedAt).slice(0, 10))}` : 'Not yet', { money: false, ok: !!ot.releasedAt });
    if (ot.releasedAt) line('Changed since the release', ot.changedSinceRelease, { money: false, ok: ot.changedSinceRelease === 0 });
    line('Payable to a bank account', ot.payableAmount, { note: countText(ot.payable) });
    line('Cannot be paid (bank details)', ot.leftOut.reduce((t, x) => t + num(x.net), 0), { note: ot.leftOut.length ? `${countText(ot.leftOut.length)}: ${ot.leftOut.map((x) => x.name).join(', ')}` : 'None', ok: ot.leftOut.length === 0 });
    r += 1;
  }

  const b = data.bank;
  block('21 · Bank file against approved net pay');
  line('Net pay on the salary sheets (both sheets)', b.netTotal, { note: countText(b.netCount) });
  line('Bank file total', b.total, { note: countText(b.count) });
  line('Left out of the bank file', b.leftTotal, { note: `${countText(b.left.length)} — see the Not in bank file tab` });
  line('Bank file + left out = net pay', b.balances ? 'Matches' : 'DOES NOT MATCH', { money: false, ok: b.balances });
  line('Figures ID (must match the bank file\'s Control tab)', data.figuresId, { money: false });
  line('Salary on hold (not on the salary sheet at all)', data.lists.held.length, { money: false, note: 'See the On hold tab.' });
}

function signOffSheet(wb, meta) {
  const ws = wb.addWorksheet('Sign-off');
  stampRows(ws, 'Checker sign-off', meta, 5);
  ws.columns = [{ width: 6 }, { width: 70 }, { width: 34 }, { width: 10 }, { width: 34 }];
  headerCells(ws.getRow(4), ['#', 'Check point', 'Where to look in this pack', 'Done ✓', 'Checker remark']);
  let r = 5;
  CHECKLIST.forEach(([n, text, where]) => {
    const row = ws.getRow(r);
    if (text == null) {
      ws.mergeCells(r, 1, r, 5);
      row.getCell(1).value = n;
      row.getCell(1).font = { bold: true };
      row.getCell(1).fill = BAND_FILL;
    } else {
      [n, text, where, '', ''].forEach((v, j) => {
        const c = row.getCell(j + 1);
        c.value = v;
        c.border = BOX;
        c.alignment = { wrapText: true, vertical: 'top' };
        if (j >= 3) c.fill = CHECK_FILL;
      });
    }
    r += 1;
  });
  r += 1;
  [['Prepared by (maker)', meta.generatedBy], ['Checker name', ''], ['Signature & date', ''], ['Approved for bank upload by', ''], ['Approval date / email', '']]
    .forEach(([label, value]) => {
      const row = ws.getRow(r);
      row.getCell(2).value = label;
      row.getCell(2).font = { bold: true };
      row.getCell(3).value = value;
      row.getCell(3).border = BOX;
      if (!value) row.getCell(3).fill = CHECK_FILL;
      r += 1;
    });
  ws.getCell(r + 1, 2).value = 'The checker must not be the person who prepared the payroll. Check only this version (see the stamp above).';
  ws.getCell(r + 1, 2).font = { italic: true };
}

/**
 * The workbook. `meta`: { company, monthText, stamp, final, generatedBy }.
 */
export function buildCheckerWorkbook(ExcelJS, data, meta) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'CrewCore';
  wb.created = new Date();
  const L = data.lists;
  summarySheet(wb, data, meta);
  signOffSheet(wb, meta);

  listSheet(wb, 'Headcount changes', meta, {
    title: 'Headcount changes', intro: '1 · Everyone not simply on both last month\'s and this month\'s sheet. Other additions / drops need a reason.',
    columns: [...WHO, { key: 'kind', label: 'Change', width: 14 }, { key: 'why', label: 'Detail', width: 44, wrap: true }, CHECKED, REMARK],
    rows: L.headcountChanges.map((p) => ({ ...p, kind: { joiner: 'Joiner', added: 'Other addition', left: 'Left', held: 'On hold', dropped: 'Other drop' }[p.kind] })),
  });
  listSheet(wb, 'Joiners', meta, {
    title: 'Joiners', intro: '3, 6 · Joined this month: verify documents and physical presence before the first salary, and the joining date against HR\'s list.',
    columns: [...WHO, { key: 'joinDate', label: 'Joining date', width: 13 }, { key: 'paidDays', label: 'Paid days', width: 10 }, { key: 'net', label: 'Net pay', money: true },
      { key: 'docs', label: 'Documents verified (Y/N)', check: true, width: 12 }, { key: 'present', label: 'Physically verified (Y/N)', check: true, width: 12 }, REMARK],
    rows: L.joiners,
  });
  listSheet(wb, 'Leavers', meta, {
    title: 'Leavers', intro: '6, 7 · Left or leaving this month (the Inactive employees sheet): check the last day, notice pay / recovery and full and final.',
    columns: [...WHO, { key: 'joinDate', label: 'Joining date', width: 13 }, { key: 'lastDay', label: 'Last day', width: 13 }, { key: 'paidDays', label: 'Paid days', width: 10 },
      { key: 'net', label: 'Net pay', money: true }, { key: 'advanceBalance', label: 'Advance balance', money: true }, { key: 'fnf', label: 'Full and final', width: 30, wrap: true },
      { key: 'notice', label: 'Notice pay / recovery', check: true, width: 16 }, REMARK],
    rows: L.leavers,
  });
  listSheet(wb, 'On hold', meta, {
    title: 'Salary on hold', intro: '11 · Salary withheld (long absence, absconding…): not on the salary sheet and not in the bank file.',
    columns: [...WHO, { key: 'reason', label: 'Reason', width: 36, wrap: true }, CHECKED, REMARK],
    rows: L.held,
  });
  listSheet(wb, 'Not in bank file', meta, {
    title: 'Left out of the bank file', intro: '5 · Not paid until the bank details are corrected (or nothing to pay).',
    columns: [...WHO, { key: 'reason', label: 'Why', width: 18 }, { key: 'bankName', label: 'Bank', width: 16 }, { key: 'bankAcc', label: 'Account no.', width: 20 },
      { key: 'ifsc', label: 'IFSC', width: 13 }, { key: 'net', label: 'Net pay', money: true }, REMARK],
    rows: L.bankLeftOut,
  });
  listSheet(wb, 'Bank changed', meta, {
    title: 'Bank details changed since last month', intro: '4 · Check each change against the proof (cancelled cheque / passbook) before the bank upload.',
    columns: [...WHO, { key: 'wasAcc', label: 'Last month account', width: 20 }, { key: 'wasIfsc', label: 'Last month IFSC', width: 13 },
      { key: 'nowBank', label: 'Bank now', width: 16 }, { key: 'nowAcc', label: 'Account now', width: 20 }, { key: 'nowIfsc', label: 'IFSC now', width: 13 },
      { key: 'proof', label: 'Proof checked (Y/N)', check: true, width: 12 }, REMARK],
    rows: L.bankChanged,
  });
  listSheet(wb, 'Duplicates', meta, {
    title: 'Duplicates', intro: '2 · Same bank account, same employee code or same name on more than one line: make sure no one is paid twice.',
    columns: [...WHO, { key: 'account', label: 'Account no.', width: 20 }, { key: 'what', label: 'Repeated with', width: 50, wrap: true }, CHECKED, REMARK],
    rows: L.duplicates,
  });
  listSheet(wb, 'No UAN-ESIC no.', meta, {
    title: 'PF / ESIC without the number', intro: '18 · Marked "yet to be generated" in the salary sheet\'s PAYROLL REMARK column.',
    columns: [...WHO, { key: 'pf', label: 'PF (Y/N)', width: 8 }, { key: 'uan', label: 'UAN', width: 16 }, { key: 'esic', label: 'ESIC (Y/N)', width: 8 },
      { key: 'esicNo', label: 'ESIC no.', width: 16 }, { key: 'remark', label: 'Payroll remark', width: 34, wrap: true }, REMARK],
    rows: L.noUanEsic,
  });
  listSheet(wb, 'Net pay change', meta, {
    title: 'Net pay change over ±10%', intro: '12 · Net pay more than 10% away from last month (OT and arrears left out of both). Each needs a reason.',
    columns: [...WHO, { key: 'lastNet', label: 'Last month net', money: true }, { key: 'net', label: 'This month net', money: true }, { key: 'change', label: 'Change % (without OT / arrears)', width: 12 },
      { key: 'paidDays', label: 'Paid days', width: 9 }, { key: 'overtime', label: 'OT', money: true }, { key: 'arrearPlus', label: 'Arrear (+)', money: true },
      { key: 'arrearMinus', label: 'Arrear deduction', money: true }, { key: 'reason', label: 'Reason', check: true, width: 30 }],
    rows: L.netChange,
  });
  listSheet(wb, 'Above master gross', meta, {
    title: 'Earning above master gross', intro: '15 · Total earnings above the employee\'s own master gross: must be approved OT / arrears.',
    columns: [...WHO, { key: 'gross', label: 'Master gross', money: true }, { key: 'earnings', label: 'Total earnings', money: true }, { key: 'over', label: 'Above by', money: true },
      { key: 'overtime', label: 'OT', money: true }, { key: 'arrearPlus', label: 'Arrear (+)', money: true }, { key: 'remark', label: 'Arrear remark', width: 30, wrap: true },
      { key: 'approved', label: 'Approved (Y/N)', check: true, width: 11 }, REMARK],
    rows: L.aboveGross,
  });
  listSheet(wb, 'Paid days by HR', meta, {
    title: 'Paid days set by HR', intro: `8, 9 · Paid days HR typed that differ from what attendance gives${meta.draft ? '' : ' (attendance as it is now)'}: each needs approval from the authorised person.`,
    columns: [...WHO, { key: 'autoDays', label: 'Attendance gives', width: 11 }, { key: 'hrDays', label: 'HR set', width: 9 }, { key: 'diff', label: 'Difference (days)', width: 10 },
      { key: 'present', label: 'Present days', width: 10 }, { key: 'paidDays', label: 'Paid days on sheet', width: 10 }, { key: 'approvedBy', label: 'Approved by', check: true, width: 18 }, REMARK],
    rows: L.hrDays,
  });
  listSheet(wb, 'Attendance corrections', meta, {
    title: 'Attendance corrections', intro: '9 · Every attendance day changed this month: one-off edits first (the "Look at" ones need approval), then bulk changes (one reason for many employees, e.g. a holiday timing).',
    columns: [...WHO, { key: 'date', label: 'Day', width: 12 }, { key: 'before', label: 'Before', width: 18 }, { key: 'after', label: 'After', width: 18 },
      { key: 'reason', label: 'Reason', width: 30, wrap: true }, { key: 'by', label: 'Changed by', width: 22 }, { key: 'when', label: 'Changed on', width: 12 },
      { key: 'flags', label: 'Look at', width: 30, wrap: true }, { key: 'empEdits', label: 'One-off edits of this employee', width: 11 },
      { key: 'bulk', label: 'Bulk change', width: 24, wrap: true }, { key: 'approvedBy', label: 'Approved by', check: true, width: 18 }],
    rows: L.corrections,
  });
  listSheet(wb, 'OT & arrears', meta, {
    title: 'Overtime and arrears / incentives', intro: '10 · Check each against its approval. (Factory OT from Oct 2026 is on the Factory OT sheet, not here.)',
    columns: [...WHO, { key: 'overtime', label: 'OT', money: true }, { key: 'arrearPlus', label: 'Arrear / incentive (+)', money: true },
      { key: 'arrearMinus', label: 'Arrear deduction', money: true }, { key: 'remark', label: 'Arrear remark', width: 36, wrap: true },
      { key: 'approvedBy', label: 'Approved by', check: true, width: 18 }, REMARK],
    rows: L.otArrears,
  });
  if (data.factoryOt) {
    listSheet(wb, 'Factory OT', meta, {
      title: 'Factory OT sheet', intro: '10, 21 · Overtime paid apart from the monthly salary (gross ÷ month days ÷ 8 per hour). Hours set by HR replace the ones attendance gives — check those against the approval.',
      columns: [...WHO, { key: 'base', label: 'OT on (gross)', money: true }, { key: 'perHour', label: 'Per hour', width: 9 },
        { key: 'attHours', label: 'Hours from attendance', width: 11 }, { key: 'hrHours', label: 'Hours set by HR', width: 10 }, { key: 'hours', label: 'OT hours paid', width: 10 },
        { key: 'pay', label: 'OT amount', money: true }, { key: 'released', label: 'Released amount', money: true }, { key: 'releasedDiff', label: 'Changed since release', money: true },
        { key: 'bankAcc', label: 'Account no.', width: 20 }, { key: 'ifsc', label: 'IFSC', width: 13 }, { key: 'approvedBy', label: 'Approved by', check: true, width: 18 }, REMARK],
      rows: L.factoryOt,
    });
  }
  listSheet(wb, 'Advances', meta, {
    title: 'Advances (loans)', intro: '19 · Tick each against the accounts team\'s loan register — new advances and last EMIs especially.',
    columns: [...WHO, { key: 'lastClosing', label: 'Last month closing', money: true }, { key: 'added', label: 'New this month', money: true },
      { key: 'opening', label: 'Opening', money: true }, { key: 'deducted', label: 'EMI deducted', money: true }, { key: 'balance', label: 'Closing balance', money: true },
      { key: 'flags', label: 'Flags', width: 30, wrap: true }, { key: 'register', label: 'Matches register (Y/N)', check: true, width: 12 }, REMARK],
    rows: L.advances,
  });
  listSheet(wb, 'Attendance sample', meta, {
    title: 'Attendance sample', intro: `8 · ${Math.round(meta.sampleRate * 100)}% of each outlet's employees (at least ${meta.sampleMin}), the same names every download this month. Check present / paid days against the attendance record.`,
    columns: [...WHO, { key: 'monthDays', label: 'Month days', width: 9 }, { key: 'present', label: 'Present days', width: 10 }, { key: 'late', label: 'Late deduction days', width: 10 },
      { key: 'paidDays', label: 'Paid days', width: 9 }, { key: 'net', label: 'Net pay', money: true }, { key: 'matches', label: 'Matches attendance (Y/N)', check: true, width: 12 }, REMARK],
    rows: L.sample,
  });
  listSheet(wb, 'All findings', meta, {
    title: 'All review findings', intro: '9, 13, 16 · Every check the salary sheet review ran, errors first. "Does not add up" = a line whose figures do not follow the sheet formulas.',
    columns: [...WHO, { key: 'level', label: 'Level', width: 9 }, { key: 'problem', label: 'Problem', width: 26 }, { key: 'column', label: 'Column', width: 18 },
      { key: 'detail', label: 'Detail', width: 50, wrap: true }, REMARK],
    rows: L.findings,
  });
  return wb;
}
