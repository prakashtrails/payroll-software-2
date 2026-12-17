// Unit tests for the Payroll Checker Pack (lib/checkerPack) and the bank file
// split it shares with Run Payroll's bank export.
// Run: node --test tests/unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkerPackData, bankPayout, attendanceSample, headcountBridge, checkerHighlights, figuresId, attendanceCorrections, correctionsSummary, buildCheckerWorkbook, CHECKLIST } from '../../src/lib/checkerPack.js';
import { reviewAnomalies } from '../../src/lib/salarySheetReview.js';
import { payrollRemark, UAN_PENDING, ESIC_NO_PENDING } from '../../src/lib/raniwalaSheetFormulas.js';

const record = (over = {}) => ({
  'EMP CODE': 'R001', 'EMPLOYEE NAME': 'A', OUTLET: 'MI Road', 'BANK NAME': 'HDFC Bank', 'BANK ACCOUNT NO': '111', IFSC: 'HDFC0001',
  'GROSS SALARY': 20000, 'EARNED GROSS (THIS MONTH)': 20000, 'MONTH DAYS': 30, 'PRESENT DAYS': 26, 'LATE DEDUCTION DAYS': 0, 'PAID DAYS': 30,
  OVERTIME: 0, 'ARREAR / INCENTIVE (+)': 0, 'ARREAR DEDUCTION': 0, 'TOTAL EARNINGS BEFORE DEDUCTIONS': 20000,
  'PF (Y/N)': 'N', UAN: '', 'PF WAGE': 0, 'PF EMPLOYEE': 0, 'PF EMPLOYER': 0,
  'ESIC (Y/N)': 'N', 'ESIC NO': '', 'ESIC WAGE': 0, 'ESIC EMPLOYEE': 0, 'ESIC EMPLOYER': 0,
  TDS: 0, 'TOTAL DEDUCTIONS': 2000, 'NET PAY': 18000, 'ADVANCE OPENING': 0, 'ADVANCE DEDUCTED': 0, 'ADVANCE BALANCE': 0,
  ...over,
});
const line = (id, over = {}, extra = {}) => ({
  id, name: over['EMPLOYEE NAME'] || id, leaver: false,
  record: record({ 'EMP CODE': `C-${id}`, 'EMPLOYEE NAME': id, 'BANK ACCOUNT NO': `ACC-${id}`, ...over }),
  emp: { join_date: '2024-01-01', ifsc_code: 'HDFC0001', pf_number: 'U', esic_number: 'E' }, ...extra,
});

test('bank file: no account, no IFSC outside HDFC, nothing to pay are left out with the reason; HDFC first', () => {
  const out = bankPayout([
    { id: 'a', name: 'A', bankName: 'SBI', bankAcc: '1', ifsc: 'SBIN01', net: 100 },
    { id: 'b', name: 'B', bankName: 'HDFC', bankAcc: '2', ifsc: 'HDFC01', net: 200 },
    { id: 'c', name: 'C', bankName: '', bankAcc: '', ifsc: '', net: 300 },
    { id: 'd', name: 'D', bankName: 'SBI', bankAcc: '4', ifsc: '', net: 400 },
    { id: 'e', name: 'E', bankName: 'SBI', bankAcc: '5', ifsc: 'SBIN01', net: 0 },
    { id: 'f', name: 'F', bankName: 'SBI', bankAcc: '6', ifsc: 'SBIN01', net: -10 },
    // HDFC to HDFC needs only the account number.
    { id: 'g', name: 'G', bankName: 'HDFC Bank', bankAcc: '7', ifsc: '', net: 50 },
    { id: 'h', name: 'H', bankName: '', bankAcc: '8', ifsc: '', net: 60 },
    { id: 'i', name: 'I', bankName: 'HDFC', bankAcc: '000', ifsc: 'HDFC01', net: 70 },
  ], { hdfcFirst: true });
  assert.deepEqual(out.pay.map((x) => x.id), ['b', 'g', 'a']);
  assert.equal(out.count, 3);
  assert.equal(out.total, 350);
  assert.deepEqual(out.left.map((x) => [x.id, x.reason]), [
    ['c', 'No bank account'], ['d', 'No IFSC (not HDFC)'], ['e', 'Net pay ₹0'], ['f', 'Negative net pay'], ['h', 'No IFSC, bank not known'], ['i', 'No bank account'],
  ]);
  assert.equal(out.leftTotal, 820);
});

test('bank file keeps the order when HDFC first is off', () => {
  const out = bankPayout([
    { id: 'a', bankName: 'SBI', bankAcc: '1', ifsc: 'S', net: 1 },
    { id: 'b', bankName: 'HDFC', bankAcc: '2', ifsc: 'HDFC1', net: 1 },
  ]);
  assert.deepEqual(out.pay.map((x) => x.id), ['a', 'b']);
});

test('attendance sample: 15% of each outlet, at least 2, the same names every time', () => {
  const lines = [
    ...Array.from({ length: 40 }, (_, i) => line(`m${i}`, { OUTLET: 'MI Road' })),
    ...Array.from({ length: 3 }, (_, i) => line(`f${i}`, { OUTLET: 'Factory' })),
    line('solo', { OUTLET: 'Tiny' }),
  ];
  const a = attendanceSample(lines, '2026-11');
  const b = attendanceSample([...lines].reverse(), '2026-11');
  assert.deepEqual(a.map((l) => l.id).sort(), b.map((l) => l.id).sort());
  const count = (o) => a.filter((l) => l.record.OUTLET === o).length;
  assert.equal(count('MI Road'), 6); // ceil(40 × 15%)
  assert.equal(count('Factory'), 2);
  assert.equal(count('Tiny'), 1);
  const other = attendanceSample(lines, '2026-12').map((l) => l.id).sort();
  assert.notDeepEqual(other, a.map((l) => l.id).sort());
});

test('headcount bridge: last month + joiners − leavers − on hold = this month, others named', () => {
  const lines = [
    line('stay'),
    line('new', {}, { emp: { join_date: '2026-11-10' } }),
    line('back', {}, { emp: { join_date: '2025-03-01' } }),
    line('going', {}, { leaver: true, emp: { join_date: '2024-01-01', exit_date: '2026-11-15' } }),
  ];
  const prev = { stay: { net: 1 }, going: { net: 1 }, gone: { net: 1, name: 'Gone' }, hold: { net: 1 }, odd: { net: 1, name: 'Odd' } };
  const h = headcountBridge({
    lines, prev, held: [{ id: 'hold' }],
    employeesById: { gone: { exit_date: '2026-10-31', first_name: 'Gone' }, hold: { first_name: 'Hold', withheld_reason: 'absconding' }, odd: { first_name: 'Odd' } },
    outletOf: () => 'MI Road', monthStart: '2026-11-01', monthEnd: '2026-11-30',
  });
  const t = h.total;
  assert.deepEqual([t.lastMonth, t.joiners, t.added, t.left, t.held, t.dropped, t.thisMonth, t.leavingInMonth], [5, 1, 1, 1, 1, 1, 4, 1]);
  assert.equal(t.balances, true);
  const kind = Object.fromEntries(h.people.map((p) => [p.id, p.kind]));
  assert.deepEqual(kind, { new: 'joiner', back: 'added', gone: 'left', hold: 'held', odd: 'dropped' });
  assert.match(h.people.find((p) => p.id === 'hold').why, /absconding/);
});

test('headcount bridge: someone on last month\'s sheet who is no longer loaded at all has left', () => {
  const h = headcountBridge({
    lines: [line('stay')], prev: { stay: { net: 1 }, old: { net: 1, name: 'Old', code: 'R7' } },
    employeesById: { stay: {} }, monthStart: '2026-11-01', monthEnd: '2026-11-30',
  });
  const old = h.people.find((p) => p.id === 'old');
  assert.equal(old.kind, 'left');
  assert.equal(old.name, 'Old');
  assert.match(old.why, /Left before this month/);
  assert.equal(h.total.balances, true);
});

test('gross check: a gross with paise rounding up by a few paise is not above the master gross', () => {
  const d = checkerPackData({ lines: [line('a', { 'GROSS SALARY': 33370.65, 'TOTAL EARNINGS BEFORE DEDUCTIONS': 33371 })], year: 2026, month: 10 });
  assert.equal(d.lists.aboveGross.length, 0);
  assert.equal(d.totals.all.gross, 33370.65);
});

test('totals by outlet: Office leaves the Factory out; inactive on their own; grand total both', () => {
  const lines = [
    line('a', { OUTLET: 'MI Road', 'NET PAY': 100 }),
    line('b', { OUTLET: 'Factory', 'NET PAY': 200 }),
    line('c', { OUTLET: 'MI Road', 'NET PAY': 50 }, { leaver: true }),
  ];
  const d = checkerPackData({ lines, year: 2026, month: 10 });
  assert.deepEqual(d.totals.outlets.map((o) => [o.label, o.employees, o.net]), [['MI Road', 1, 100], ['Factory', 1, 200]]);
  assert.equal(d.totals.office.net, 100);
  assert.equal(d.totals.factory.net, 200);
  assert.equal(d.totals.working.net, 300);
  assert.equal(d.totals.inactive.net, 50);
  assert.equal(d.totals.all.net, 350);
  assert.equal(d.bank.total, 350);
  assert.equal(d.bank.balances, true);
});

test('gross check: earnings above the master gross are listed with the OT and arrears that explain them', () => {
  const lines = [
    line('a', { 'GROSS SALARY': 20000, OVERTIME: 1500, 'TOTAL EARNINGS BEFORE DEDUCTIONS': 21500 }),
    line('b', { 'GROSS SALARY': 30000, 'TOTAL EARNINGS BEFORE DEDUCTIONS': 25000 }),
  ];
  const d = checkerPackData({ lines, year: 2026, month: 10 });
  assert.equal(d.grossCheck.masterGross, 50000);
  assert.equal(d.grossCheck.earnings, 46500);
  assert.equal(d.grossCheck.over, -3500);
  assert.deepEqual(d.lists.aboveGross.map((x) => [x.id, x.over, x.overtime]), [['a', 1500, 1500]]);
});

test('lists: joiners, leavers, bank left out, no UAN, OT & arrears, advances with new and last EMI', () => {
  const lines = [
    line('j', {}, { emp: { join_date: '2026-11-03' } }),
    line('l', {}, { leaver: true, emp: { join_date: '2024-01-01', exit_date: '2026-11-20' } }),
    line('nobank', { 'BANK ACCOUNT NO': '' }),
    line('pf', { 'PF (Y/N)': 'Y', UAN: '' }),
    line('ot', { OVERTIME: 900, 'ARREAR / INCENTIVE (+)': 500 }),
    line('adv1', { 'ADVANCE OPENING': 5000, 'ADVANCE DEDUCTED': 1000, 'ADVANCE BALANCE': 4000 }),
    line('adv2', { 'ADVANCE OPENING': 1000, 'ADVANCE DEDUCTED': 1000, 'ADVANCE BALANCE': 0 }),
  ];
  const prev = { adv1: { net: 18000, base: 18000, advanceBalance: 2000 }, adv2: { net: 18000, base: 18000, advanceBalance: 1000 } };
  const d = checkerPackData({ lines, prev, year: 2026, month: 10 });
  assert.deepEqual(d.lists.joiners.map((x) => x.id), ['j']);
  assert.deepEqual(d.lists.leavers.map((x) => [x.id, x.lastDay]), [['l', '20 Nov 2026']]);
  assert.deepEqual(d.lists.bankLeftOut.map((x) => [x.id, x.reason]), [['nobank', 'No bank account']]);
  assert.deepEqual(d.lists.noUanEsic.map((x) => x.id), ['pf']);
  assert.deepEqual(d.lists.otArrears.map((x) => x.id), ['ot']);
  const adv = Object.fromEntries(d.lists.advances.map((x) => [x.id, x]));
  assert.equal(adv.adv1.added, 3000);
  assert.match(adv.adv1.flags, /New advance/);
  assert.match(adv.adv2.flags, /Last EMI/);
  assert.equal(d.bank.balances, true);
});

test('lists from the review findings: net pay change, bank changed, duplicates', () => {
  const lines = [
    line('a', { 'NET PAY': 12000 }),
    line('b', { 'BANK ACCOUNT NO': '999' }),
    line('c', { 'EMP CODE': 'X1' }),
    line('d', { 'EMP CODE': 'X1' }),
  ];
  const prev = {
    a: { net: 18000, base: 18000 },
    b: { net: 18000, base: 18000, bankAcc: '555', ifsc: 'HDFC0001' },
  };
  const findings = reviewAnomalies(lines, { prev });
  const d = checkerPackData({ lines, findings, prev, year: 2026, month: 10 });
  assert.deepEqual(d.lists.netChange.map((x) => [x.id, x.lastNet, x.net, x.change]), [['a', 18000, 12000, -33]]);
  assert.deepEqual(d.lists.bankChanged.map((x) => [x.id, x.wasAcc, x.nowAcc]), [['b', '555', '999']]);
  assert.deepEqual(d.lists.duplicates.map((x) => x.id).sort(), ['c', 'd']);
  assert.equal(d.lists.findings.length, 4);
  assert.equal(d.findingCounts.warnings, 4);
});

test('paid days set by HR: the saved figure against attendance, processed month too', () => {
  const lines = [line('a', {}, { days: { auto: 26, hr: 30 } }), line('b', {}, { days: { auto: 30, hr: 30 } }), line('c', {}, { days: { auto: 28 } }), line('d')];
  const d = checkerPackData({ lines, year: 2026, month: 10 });
  assert.deepEqual(d.lists.hrDays.map((x) => [x.id, x.autoDays, x.hrDays, x.diff]), [['a', 26, 30, 4]]);
});

test('payroll remark: UAN / ESIC no. yet to be generated only when that one is on and blank', () => {
  assert.equal(payrollRemark({ pfOn: true, uan: '', esicOn: false, esicNo: '' }), UAN_PENDING);
  assert.equal(payrollRemark({ pfOn: true, uan: ' ', esicOn: true, esicNo: '' }), `${UAN_PENDING}; ${ESIC_NO_PENDING}`);
  assert.equal(payrollRemark({ pfOn: true, uan: '1001', esicOn: true, esicNo: 'E9' }), '');
  assert.equal(payrollRemark({ pfOn: false, uan: '', esicOn: false, esicNo: '' }), '');
});

test('the sign-off sheet has all 22 checks, in order', () => {
  const nums = CHECKLIST.filter(([, text]) => text != null).map(([n]) => n);
  assert.deepEqual(nums, Array.from({ length: 22 }, (_, i) => i + 1));
});

test('checker panel: the bank file, then each problem with the people it is about', () => {
  const noIfsc = { join_date: '2024-01-01', ifsc_code: '', pf_number: 'U', esic_number: 'E' };
  const lines = [
    line('PAVAN', { 'EMP CODE': '200', 'BANK ACCOUNT NO': '777' }),
    line('YASH', { 'EMP CODE': '435', 'BANK ACCOUNT NO': '777' }),
    line('R1', { 'EMP CODE': '731', 'EMPLOYEE NAME': 'RAVI KUMAR' }),
    line('R2', { 'EMP CODE': '463', 'EMPLOYEE NAME': 'Ravi  Kumar' }),
    line('nob', { 'EMP CODE': '9', 'BANK ACCOUNT NO': '' }),
    line('h', { 'EMP CODE': '10', 'BANK NAME': 'HDFC', IFSC: '' }, { emp: noIfsc }),
    line('s', { 'EMP CODE': '11', 'BANK NAME': 'UTIB0000320', IFSC: '' }, { emp: noIfsc }),
  ];
  const items = checkerHighlights(lines, reviewAnomalies(lines));
  const by = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(items[0].id, 'bank-file');
  assert.equal(by['bank-file'].count, 5);
  assert.match(by['bank-file'].detail, /2 employees left out \(₹36,000\) — 1 No bank account · 1 No IFSC, bank not known/);
  assert.deepEqual(by['dup-bank'].names, ['PAVAN (200) & YASH (435) — a/c 777']);
  assert.deepEqual(by['dup-name'].names, ['RAVI KUMAR — codes 731, 463']);
  assert.deepEqual(by['no-bank'].names, ['nob (9)']);
  assert.match(by['no-ifsc'].detail, /^1 HDFC .*, 1 other banks left out/);
  assert.deepEqual(by['no-ifsc'].names, ['s (11)']);
  assert.deepEqual(by['bad-bank-name'].names, ['s (11): "UTIB0000320"']);
  assert.equal(by['net-jump'], undefined);
});

test('figures ID: the same figures give the same ID in any order; a net pay or account change gives a new one', () => {
  const a = figuresId([{ id: 'x', net: 100, bankAcc: '11' }, { id: 'y', net: 200.4, bankAcc: '2 2' }]);
  assert.match(a, /^[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.equal(figuresId([{ id: 'y', net: 200, bankAcc: '22' }, { id: 'x', net: 100, bankAcc: '11' }]), a);
  assert.notEqual(figuresId([{ id: 'x', net: 101, bankAcc: '11' }, { id: 'y', net: 200, bankAcc: '22' }]), a);
  assert.notEqual(figuresId([{ id: 'x', net: 100, bankAcc: '12' }, { id: 'y', net: 200, bankAcc: '22' }]), a);
});

test('attendance corrections: no reason, general reason, unpaid made paid, half made full, after month end; bulk grouped', () => {
  const rows = [
    { profile_id: 'a', changed_by: 'hr', date: '2026-11-03', old_status: 'Absent', new_status: 'Present', reason: '', created_at: '2026-12-02T10:00:00Z', changedByName: 'HR' },
    { profile_id: 'a', changed_by: 'hr', date: '2026-11-04', old_status: 'Half Day', new_status: 'Present', reason: 'Present', created_at: '2026-11-05T10:00:00Z' },
    { profile_id: 'a', changed_by: 'hr', date: '2026-11-05', old_status: null, new_status: 'Half Day', reason: 'forgot punch', created_at: '2026-11-06T10:00:00Z' },
    { profile_id: 'a', changed_by: 'hr', date: '2026-11-06', old_status: 'Mispunch', new_status: 'Present', reason: 'miss punch', created_at: '2026-11-06T10:00:00Z' },
    { profile_id: 'b', changed_by: 'b', date: '2026-11-07', old_status: 'Late', new_status: 'Present', reason: 'traffic', created_at: '2026-11-07T10:00:00Z', changedByName: 'B' },
    ...Array.from({ length: 10 }, (_, i) => ({ profile_id: `f${i}`, changed_by: 'hr', date: '2026-11-11', old_status: null, new_status: 'Half Day', reason: 'Diwali half day', created_at: '2026-11-12' })),
  ];
  const out = attendanceCorrections(rows, { monthEnd: '2026-11-30', who: (id) => ({ name: id.toUpperCase() }) });
  const at = (d, id = 'a') => out.find((c) => c.dateKey === d && c.profileId === id);
  assert.match(at('2026-11-03').flags, /No reason/);
  assert.match(at('2026-11-03').flags, /Unpaid day made paid \(Absent → Present\)/);
  assert.match(at('2026-11-03').flags, /after month end/);
  assert.match(at('2026-11-04').flags, /Reason too general/);
  assert.match(at('2026-11-04').flags, /Half day made full/);
  assert.match(at('2026-11-05').flags, /Unpaid day made paid \(no record → Half Day\)/);
  assert.equal(at('2026-11-06').flags, '');
  assert.equal(at('2026-11-03').empEdits, 4);
  const self = out.find((c) => c.profileId === 'b');
  assert.equal(self.flags, '');
  assert.match(self.by, /self/);
  const bulk = out.filter((c) => c.bulk);
  assert.equal(bulk.length, 10);
  assert.ok(bulk.every((c) => c.flags === '' && /10 employees that day/.test(c.bulk)));
  // A general reason shared by many is never bulk; the same reason on different days isn't either.
  const many = attendanceCorrections([
    ...Array.from({ length: 12 }, (_, i) => ({ profile_id: `p${i}`, changed_by: 'hr', date: '2026-11-02', old_status: 'Absent', new_status: 'Present', reason: 'Present' })),
    ...Array.from({ length: 12 }, (_, i) => ({ profile_id: `q${i}`, changed_by: 'hr', date: `2026-11-${String(i + 1).padStart(2, '0')}`, old_status: 'Mispunch', new_status: 'Present', reason: 'Miss punch' })),
  ], { monthEnd: '2026-11-30' });
  assert.ok(many.every((c) => !c.bulk));
  assert.equal(many.filter((c) => /Reason too general/.test(c.flags)).length, 12);
  assert.ok(!out.slice(0, 5).some((c) => c.bulk)); // one-off edits first
  const sum = correctionsSummary(out);
  assert.deepEqual([sum.edits, sum.bulkEdits, sum.single, sum.flagged, sum.unpaidToPaid, sum.halfToFull, sum.noReason, sum.generalReason, sum.afterMonthEnd],
    [15, 10, 5, 3, 2, 1, 1, 1, 1]);
  assert.deepEqual(sum.bulk, [{ reason: 'Diwali half day', edits: 10, employees: 10 }]);
  assert.deepEqual(sum.toLook.map((e) => [e.name, e.n]), [['A', 3]]);
});

test('pack data: Factory OT totals, hours set by HR, release, bank details; corrections summary', () => {
  const ot = {
    releasedAt: '2026-12-03T10:00:00Z', changedSinceRelease: 1,
    lines: [
      { id: 'f1', code: 'F1', name: 'F1', outlet: 'Factory', hours: 10, attHours: 10, hrSet: false, pay: 1000, released: 1000, bankName: 'HDFC', bankAcc: '1', ifsc: '' },
      { id: 'f2', code: 'F2', name: 'F2', outlet: 'Factory', hours: 6, attHours: 2, hrSet: true, pay: 600, released: 500, bankName: '', bankAcc: '', ifsc: '' },
    ],
  };
  const corrections = [{ profile_id: 'a', changed_by: 'hr', date: '2026-11-03', old_status: 'Absent', new_status: 'Present', reason: '', created_at: '2026-11-04' }];
  const d = checkerPackData({ lines: [line('a')], year: 2026, month: 10, ot, corrections });
  assert.deepEqual([d.factoryOt.employees, d.factoryOt.hours, d.factoryOt.amount, d.factoryOt.hrSet, d.factoryOt.payable], [2, 16, 1600, 1, 1]);
  assert.deepEqual(d.factoryOt.leftOut.map((x) => x.name), ['F2']);
  assert.equal(d.lists.factoryOt.find((o) => o.id === 'f2').releasedDiff, 100);
  assert.equal(d.lists.factoryOt.find((o) => o.id === 'f1').hrHours, '');
  assert.deepEqual([d.correctionSummary.edits, d.correctionSummary.noReason, d.correctionSummary.unpaidToPaid], [1, 1, 1]);
  assert.equal(d.lists.corrections[0].name, 'a');
  assert.match(d.figuresId, /^[0-9A-F]{4}-[0-9A-F]{4}$/);
});

test('checker panel: errors first, paid without attendance, ₹0 net, OT, corrections; inactive counted', () => {
  const lines = [
    line('err', { 'GROSS SALARY': 0, 'EMP CODE': 'E1' }),
    line('abs', { 'PRESENT DAYS': 0, 'EMP CODE': 'E2' }, { leaver: true }),
    line('zero', { 'NET PAY': 0, 'EMP CODE': 'E3' }),
  ];
  const ot = { releasedAt: null, lines: [{ id: 'f', code: 'F', name: 'F', hours: 4, attHours: 0, hrSet: true, pay: 400, bankName: 'HDFC', bankAcc: '9', ifsc: 'HDFC0' }] };
  const corrections = [{ profile_id: 'abs', changed_by: 'hr', date: '2026-11-03', old_status: 'Absent', new_status: 'Present', reason: '' }];
  const items = checkerHighlights(lines, reviewAnomalies(lines), { ot, corrections, monthEnd: '2026-11-30' });
  const by = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.deepEqual(items.slice(0, 4).map((i) => i.id), ['bank-file', 'errors', 'no-attendance', 'zero-net']);
  assert.match(by.errors.names[0], /^err \(E1\): No gross salary/);
  assert.equal(by.errors.title, 'Errors in the pay');
  assert.equal(by['no-attendance'].inactive, 1);
  assert.equal(by.errors.inactive, 0);
  assert.match(by['factory-ot'].title, /1 employee, 4 h, ₹400/);
  assert.match(by['factory-ot'].detail, /not released yet/);
  assert.deepEqual(by['factory-ot'].names, ['F (F): 4 h set by HR, attendance 0 h']);
  assert.equal(by.corrections.count, 1);
  assert.match(by.corrections.detail, /1 unpaid days made paid · 1 without a reason/);
  assert.deepEqual(by.corrections.names, ['abs (E2): 1']);
});

test('checker workbook builds every tab, with the Figures ID, Factory OT and corrections', async () => {
  const { default: ExcelJS } = await import('exceljs');
  const lines = [line('a', { 'EMP CODE': 'A1' }, { days: { auto: 26, hr: 28 } }), line('b', { 'EMP CODE': 'B1', OUTLET: 'Factory' })];
  const ot = { releasedAt: null, lines: [{ id: 'b', code: 'B1', name: 'b', outlet: 'Factory', hours: 5, attHours: 5, hrSet: false, base: 20000, perHour: 83.33, pay: 416.67, bankName: 'HDFC', bankAcc: '1', ifsc: '' }] };
  const corrections = [{ profile_id: 'a', changed_by: 'hr', date: '2026-11-03', old_status: 'Absent', new_status: 'Present', reason: '' }];
  const data = checkerPackData({ lines, findings: reviewAnomalies(lines), year: 2026, month: 10, ot, corrections });
  const wb = buildCheckerWorkbook(ExcelJS, data, { company: 'Co', monthText: 'November 2026', stamp: 'Version: FINAL', final: true, draft: false, generatedBy: 'HR', sampleRate: 0.15, sampleMin: 2, figuresId: data.figuresId });
  const names = wb.worksheets.map((w) => w.name);
  for (const n of ['Summary', 'Sign-off', 'Paid days by HR', 'Attendance corrections', 'Factory OT', 'All findings']) assert.ok(names.includes(n), n);
  assert.equal(names.length, 19);
  assert.match(String(wb.getWorksheet('Summary').getCell(2, 1).value), new RegExp(`^Figures ID ${data.figuresId}`));
  const text = (ws) => { const t = []; ws.eachRow((r) => r.eachCell((c) => t.push(String(c.value ?? '')))); return t.join(' | '); };
  assert.match(text(wb.getWorksheet('Summary')), /Factory OT — paid apart/);
  assert.match(text(wb.getWorksheet('Summary')), /Attendance corrections this month/);
  assert.match(text(wb.getWorksheet('Attendance corrections')), /Unpaid day made paid/);
  assert.match(text(wb.getWorksheet('Paid days by HR')), /28/);
  await wb.xlsx.writeBuffer();
});
