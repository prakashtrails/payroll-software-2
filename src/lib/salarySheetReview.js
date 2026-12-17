// Salary sheet review (Raniwala Run Payroll › Salary Sheet): the checks run
// over every line of the sheet before HR finalizes the month. Each finding
// points at a sheet column so the review grid can colour that cell.
//
// Levels: 'error' stops Finalize (the pay would be wrong), 'warn' is shown and
// HR confirms past it, 'info' is only a note (e.g. HR changed the paid days).
//
// A line is { id, name, leaver, record, emp, pay, autoDays, hrDays }:
//   record   the salary sheet row (column name → value), the same object the
//            Excel download is built from, so what is checked is what downloads
//   emp      the employee record now (UAN, ESIC no., IFSC)
//   pay      the draft calculation (calcRaniwalaPay) — null once processed
//   autoDays paid days worked out from attendance; hrDays what HR typed (or undefined)

import { evalFormula } from './salarySheetExport.js';
import { RANIWALA_RULES } from './raniwalaPayroll.js';
import { ARREAR_PLUS_COL, ARREAR_MINUS_COL } from './raniwalaSheetFormulas.js';

export const LEVEL_RANK = { error: 3, warn: 2, info: 1 };

/** Every kind of finding, in the order the filter chips show them. */
export const ANOMALY_TYPES = {
  'no-gross': { level: 'error', label: 'No gross salary' },
  'negative-net': { level: 'error', label: 'Negative net pay' },
  'days-over': { level: 'error', label: 'Paid days over month days' },
  stale: { level: 'error', label: 'Salary changed after processing' },
  mismatch: { level: 'error', label: 'Does not add up' },
  'pf-off-compulsory': { level: 'warn', label: 'PF off though compulsory' },
  'esic-off-covered': { level: 'warn', label: 'ESIC off though covered' },
  'no-bank': { level: 'warn', label: 'No bank account' },
  'no-ifsc': { level: 'warn', label: 'No IFSC' },
  'dup-bank': { level: 'warn', label: 'Bank account shared' },
  'dup-code': { level: 'warn', label: 'Employee code repeated' },
  'dup-name': { level: 'warn', label: 'Same name twice' },
  'bank-changed': { level: 'warn', label: 'Bank changed since last month' },
  'bad-bank-name': { level: 'warn', label: 'Bank name missing or wrong' },
  'no-days': { level: 'warn', label: 'No paid days' },
  'zero-net': { level: 'warn', label: 'Net pay ₹0' },
  'no-attendance': { level: 'warn', label: 'Paid without attendance' },
  shortfall: { level: 'warn', label: 'TDS / advance not fully taken' },
  'retention-date': { level: 'warn', label: 'Retention without probation date' },
  'no-uan': { level: 'warn', label: 'PF without UAN' },
  'no-esic-no': { level: 'warn', label: 'ESIC without ESIC no.' },
  'net-jump': { level: 'warn', label: 'Net pay far from last month' },
  'esic-forced': { level: 'info', label: 'ESIC set Yes by HR' },
  'hr-days': { level: 'info', label: 'Paid days set by HR' },
  late: { level: 'info', label: 'Late deduction' },
};

/**
 * Net pay this far off last month's (either way) is flagged. Raniwala's
 * payroll checker list (Dec 2026): ±10%, compared without OT and arrears so
 * the Factory's overtime does not flag every month.
 */
export const NET_JUMP_RATIO = 0.10;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const blank = (v) => String(v ?? '').trim() === '';
const rupees = (n) => `₹${Math.round(num(n)).toLocaleString('en-IN')}`;
const accountKey = (v) => String(v ?? '').replace(/\s+/g, '').toUpperCase();

/** An HDFC Bank account: by the bank name or the IFSC (HDFC to HDFC needs no IFSC). */
export const isHdfcAccount = ({ bankName, ifsc }) => /hdfc/i.test(bankName || '') || /^HDFC/i.test(ifsc || '');

/** Looks like an IFSC code (4 letters, 0, 6 letters / digits) rather than a bank's name. */
const IFSC_LIKE = /^[A-Z]{4}0[A-Z0-9]{6}$/i;

/**
 * What is wrong with a bank name, or null: blank, an IFSC code typed into the
 * name, or no letters at all ("0"). Nov 2026 data had all three.
 */
export function bankNameProblem(name) {
  const n = String(name ?? '').trim();
  if (!n) return 'No bank name';
  if (IFSC_LIKE.test(n)) return `Bank name is an IFSC code ("${n}")`;
  if (!/[A-Za-z]/.test(n)) return `Bank name is "${n}"`;
  return null;
}

/**
 * A bank account number as a real one, or '' for a placeholder: blank, all
 * zeros, a dash, "NA" / "NIL" (Nov 2026 payslips had "0" for some).
 */
export function realAccount(v) {
  const cleaned = String(v ?? '').replace(/[\s-]+/g, '');
  if (!/[1-9A-Za-z]/.test(cleaned) || /^(NA|N\/A|NIL|NONE|NULL)$/i.test(cleaned)) return '';
  return cleaned;
}
const nameKey = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** A sheet line's net pay without its OT and one-month arrears / incentives. */
export const netWithoutExtras = (r) => num(r['NET PAY']) - num(r.OVERTIME) - num(r[ARREAR_PLUS_COL]) + num(r[ARREAR_MINUS_COL]);

/**
 * Last month's payslips as the checks need them, per employee id:
 * { net, base (net without OT / arrears), bankAcc, ifsc, advanceBalance, name, code }.
 * `breakdownOf(slip)` gives the slip's breakdown.raniwala figures.
 */
export function prevSlipInfo(slips = [], breakdownOf = () => ({})) {
  return Object.fromEntries((slips || []).map((s) => {
    const d = breakdownOf(s) || {};
    const arrears = Array.isArray(d.arrears) ? d.arrears : [];
    const plus = arrears.filter((a) => a.category !== 'deduction').reduce((t, a) => t + num(a.amount), 0);
    const minus = arrears.filter((a) => a.category === 'deduction').reduce((t, a) => t + num(a.amount), 0);
    const net = num(s.net_pay);
    return [s.profile_id, {
      net, base: net - num(d.overtime) - plus + minus,
      bankAcc: String(d.bankAcc || '').trim(), ifsc: String(d.ifsc || '').trim(),
      advanceBalance: num(d.advanceBalance), name: s.emp_name || '', code: d.empCode || '',
    }];
  }));
}

/**
 * `{ [lineId]: [{ code, level, key, text }] }` for every line with a finding.
 * `prevNet` is last month's net pay per employee id, `stale` the employees
 * whose salary changed after the month was processed ({ id, slipGross, gross }).
 * `ties` (lib/raniwalaSheetFormulas SHEET_TIES) are columns that must add up
 * from the line's other columns by `formulas`; a line's `parts` (two-run
 * month) allows ₹1 per extra part on the ones worked out per part.
 */
export function reviewAnomalies(lines, { prev = null, prevNet = {}, stale = [], ties = [], formulas = {} } = {}) {
  // `prev` (prevSlipInfo) or, older callers, just last month's net per id.
  const last = prev || Object.fromEntries(Object.entries(prevNet).map(([id, n]) => [id, { net: num(n), base: num(n) }]));
  const out = {};
  const add = (id, code, key, text) => {
    (out[id] || (out[id] = [])).push({ code, level: ANOMALY_TYPES[code].level, key, text });
  };

  // Accounts used by more than one employee on this sheet.
  const byAccount = {};
  lines.forEach((l) => {
    const acc = realAccount(l.record['BANK ACCOUNT NO']);
    if (acc) (byAccount[acc] || (byAccount[acc] = [])).push(l);
  });
  // Employee codes and names that appear on more than one line.
  const byCode = {};
  const byName = {};
  lines.forEach((l) => {
    const code = String(l.record['EMP CODE'] ?? '').trim().toUpperCase();
    if (code) (byCode[code] || (byCode[code] = [])).push(l);
    const name = nameKey(l.record['EMPLOYEE NAME'] ?? l.name);
    if (name) (byName[name] || (byName[name] = [])).push(l);
  });
  const staleById = Object.fromEntries(stale.map((s) => [s.id, s]));

  lines.forEach((l) => {
    const r = l.record;
    const gross = num(r['GROSS SALARY']);
    const net = num(r['NET PAY']);
    const paid = num(r['PAID DAYS']);
    const monthDays = num(r['MONTH DAYS']);
    const present = r['PRESENT DAYS'];

    if (gross <= 1) add(l.id, 'no-gross', 'GROSS SALARY', 'No gross salary on the employee record (₹0 or the ₹1 placeholder)');
    if (net < 0) add(l.id, 'negative-net', 'NET PAY', `Deductions are more than the pay by ${rupees(-net)}`);
    if (monthDays && paid > monthDays) add(l.id, 'days-over', 'PAID DAYS', `${paid} paid days in a ${monthDays}-day month`);
    if (staleById[l.id]) {
      const s = staleById[l.id];
      add(l.id, 'stale', 'GROSS SALARY', `Salary changed after processing: payslip has ${rupees(s.slipGross)}, record now ${rupees(s.gross)}`);
    }

    if (!realAccount(r['BANK ACCOUNT NO'])) {
      add(l.id, 'no-bank', 'BANK ACCOUNT NO', blank(r['BANK ACCOUNT NO'])
        ? 'No bank account on the employee record'
        : `"${String(r['BANK ACCOUNT NO']).trim()}" is not an account number — left out of the bank file`);
    } else {
      if (l.emp && blank(l.emp.ifsc_code)) {
        add(l.id, 'no-ifsc', 'IFSC', isHdfcAccount({ bankName: r['BANK NAME'], ifsc: r.IFSC })
          ? 'No IFSC — an HDFC account, paid on the account number alone'
          : 'No IFSC — left out of the bank file until it is filled');
      }
      const nameProblem = bankNameProblem(r['BANK NAME']);
      if (nameProblem) add(l.id, 'bad-bank-name', 'BANK NAME', nameProblem);
    }
    const acc = realAccount(r['BANK ACCOUNT NO']);
    const sharing = acc ? (byAccount[acc] || []).filter((o) => o.id !== l.id) : [];
    if (sharing.length) add(l.id, 'dup-bank', 'BANK ACCOUNT NO', `Same account as ${sharing.map((o) => o.name).join(', ')}`);
    const code = String(r['EMP CODE'] ?? '').trim().toUpperCase();
    const sameCode = code ? (byCode[code] || []).filter((o) => o.id !== l.id) : [];
    if (sameCode.length) add(l.id, 'dup-code', 'EMP CODE', `Code ${code} is also on ${sameCode.map((o) => o.name).join(', ')}`);
    const name = nameKey(r['EMPLOYEE NAME'] ?? l.name);
    const sameName = name ? (byName[name] || []).filter((o) => o.id !== l.id) : [];
    if (sameName.length) add(l.id, 'dup-name', 'EMPLOYEE NAME', `Same name as ${sameName.map((o) => o.record['EMP CODE'] || o.name).join(', ')} — check it is not the same person paid twice`);
    const was = last[l.id];
    if (realAccount(was?.bankAcc) && realAccount(acc)) {
      const accChanged = accountKey(was.bankAcc) !== accountKey(acc);
      const ifscChanged = !!was.ifsc && !blank(r.IFSC) && accountKey(was.ifsc) !== accountKey(r.IFSC);
      if (accChanged || ifscChanged) {
        add(l.id, 'bank-changed', accChanged ? 'BANK ACCOUNT NO' : 'IFSC',
          `Last month ${was.bankAcc}${was.ifsc ? ` / ${was.ifsc}` : ''} — check the proof for the new ${accChanged ? 'account' : 'IFSC'}`);
      }
    }

    if (paid <= 0 && !l.leaver && gross > 1) add(l.id, 'no-days', 'PAID DAYS', 'No paid days this month');
    if (net === 0 && paid > 0) add(l.id, 'zero-net', 'NET PAY', 'Paid days but nothing to pay');
    if (present !== '' && present != null && num(present) === 0 && paid > 0) {
      add(l.id, 'no-attendance', 'PRESENT DAYS', `${paid} days paid with no day attended`);
    }

    if (l.pay?.shortfall?.tds > 0) add(l.id, 'shortfall', 'TDS', `Pay too low: TDS short by ${rupees(l.pay.shortfall.tds)}`);
    if (l.pay?.shortfall?.advance > 0) add(l.id, 'shortfall', 'ADVANCE DEDUCTED', `Pay too low: advance short by ${rupees(l.pay.shortfall.advance)} (stays in the balance)`);
    if (l.pay?.retention?.state === 'no-date') add(l.id, 'retention-date', 'RETENTION', 'Retention picked but no probation completion date — nothing is held back');

    if (num(r['PF EMPLOYEE']) > 0 && l.emp && blank(l.emp.pf_number)) add(l.id, 'no-uan', 'PF EMPLOYEE', 'PF deducted but no UAN on the employee record');
    if (num(r['ESIC EMPLOYEE']) > 0 && l.emp && blank(l.emp.esic_number)) add(l.id, 'no-esic-no', 'ESIC EMPLOYEE', 'ESIC deducted but no ESIC number on the employee record');

    // Compared without OT and arrears on both sides; not for a leaver (part month).
    const base = netWithoutExtras(r);
    if (was && !l.leaver && num(was.base) > 0 && base > 0 && Math.abs(base - num(was.base)) / num(was.base) > NET_JUMP_RATIO) {
      const pct = Math.round(((base - num(was.base)) / num(was.base)) * 100);
      const extras = base !== net || num(was.base) !== num(was.net) ? ' without OT / arrears' : '';
      add(l.id, 'net-jump', 'NET PAY', `Last month ${rupees(was.net)}, now ${rupees(net)} (${pct > 0 ? '+' : ''}${pct}%${extras})`);
    }

    // Every total on the line adds up from its own columns.
    const get = (k) => num(r[k]);
    ties.forEach((t) => {
      if (!formulas[t.key] || !(t.key in r)) return;
      let expected;
      try { expected = evalFormula(formulas[t.key], get); } catch { return; }
      const slack = (t.perPart && num(l.parts) > 1 ? num(l.parts) - 1 : 0) + 0.005;
      if (typeof expected === 'number' && Math.abs(expected - num(r[t.key])) > slack) {
        add(l.id, 'mismatch', t.key, `Does not add up: ${t.label} = ${rupees(expected)}, sheet has ${rupees(r[t.key])}`);
      }
    });

    // PF / ESIC against the statutory limits (on the full-month Basic).
    const fullBasic = num(r['BASIC (FULL MONTH)']);
    const reason = (k) => (r[k] ? ` — ${r[k]}` : '');
    if (r['PF (Y/N)'] === 'N' && paid > 0 && fullBasic > 0 && fullBasic <= RANIWALA_RULES.pfBasicCeiling) {
      add(l.id, 'pf-off-compulsory', 'PF (Y/N)', `No PF although Basic ${rupees(fullBasic)} is ₹${RANIWALA_RULES.pfBasicCeiling.toLocaleString('en-IN')} or less${reason('PF REASON')}`);
    }
    if (r['ESIC (Y/N)'] === 'N' && paid > 0 && fullBasic > 0 && fullBasic <= RANIWALA_RULES.esicBasicLimit) {
      add(l.id, 'esic-off-covered', 'ESIC (Y/N)', `No ESIC although Basic ${rupees(fullBasic)} is ₹${RANIWALA_RULES.esicBasicLimit.toLocaleString('en-IN')} or less${reason('ESIC REASON')}`);
    }
    if (r['ESIC (Y/N)'] === 'Y' && fullBasic > RANIWALA_RULES.esicBasicLimit) {
      add(l.id, 'esic-forced', 'ESIC (Y/N)', `ESIC above the ₹${RANIWALA_RULES.esicBasicLimit.toLocaleString('en-IN')} Basic limit${reason('ESIC REASON')}`);
    }

    if (l.hrDays !== undefined && l.autoDays !== undefined && num(l.hrDays) !== num(l.autoDays)) {
      add(l.id, 'hr-days', 'PAID DAYS', `Set by HR — attendance gives ${l.autoDays}`);
    }
    if (num(r['LATE DEDUCTION DAYS']) > 0) add(l.id, 'late', 'LATE DEDUCTION DAYS', `${r['LATE DEDUCTION DAYS']} day(s) taken off for late coming`);
  });
  return out;
}

/** The worst level among a line's findings (null when it has none). */
export function worstLevel(findings = []) {
  return findings.reduce((w, f) => (!w || LEVEL_RANK[f.level] > LEVEL_RANK[w] ? f.level : w), null);
}

/** `{ error, warn, info, byCode: { [code]: lines } }` over the whole sheet. */
export function anomalyCounts(byLine) {
  const counts = { error: 0, warn: 0, info: 0, byCode: {} };
  Object.values(byLine).forEach((findings) => {
    const levels = new Set(findings.map((f) => f.level));
    levels.forEach((lv) => { counts[lv] += 1; });
    new Set(findings.map((f) => f.code)).forEach((c) => { counts.byCode[c] = (counts.byCode[c] || 0) + 1; });
  });
  return counts;
}
