// Unit tests for the Salary Sheet review checks (lib/salarySheetReview).
// Run: node --test tests/unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewAnomalies, anomalyCounts, worstLevel } from '../../src/lib/salarySheetReview.js';

const record = (over = {}) => ({
  'EMP CODE': 'R001', 'EMPLOYEE NAME': 'A', 'BANK NAME': 'HDFC', 'BANK ACCOUNT NO': '111',
  'GROSS SALARY': 20000, 'MONTH DAYS': 30, 'PRESENT DAYS': 26, 'PAID DAYS': 30, 'LATE DEDUCTION DAYS': 0,
  'PF EMPLOYEE': 0, 'ESIC EMPLOYEE': 0, 'NET PAY': 18000, ...over,
});
const line = (id, over = {}, extra = {}) => ({
  id, name: id, leaver: false, record: record({ 'EMP CODE': `R-${id}`, 'EMPLOYEE NAME': `Name ${id}`, 'BANK ACCOUNT NO': `ACC-${id}`, ...over }), emp: { ifsc_code: 'HDFC0001', pf_number: 'UAN1', esic_number: 'E1' }, pay: null, ...extra,
});
const codes = (out, id) => (out[id] || []).map((f) => f.code).sort();

test('a clean line has no findings', () => {
  assert.deepEqual(reviewAnomalies([line('a')]), {});
});

test('errors: no gross, negative net, paid days over month days', () => {
  const out = reviewAnomalies([line('a', { 'GROSS SALARY': 1, 'NET PAY': -50, 'PAID DAYS': 31 })]);
  assert.deepEqual(codes(out, 'a'), ['days-over', 'negative-net', 'no-gross']);
  assert.equal(worstLevel(out.a), 'error');
});

test('bank: missing account, missing IFSC, shared account', () => {
  const out = reviewAnomalies([
    line('a', { 'BANK ACCOUNT NO': '' }),
    line('b', {}, { emp: { ifsc_code: '', pf_number: 'x', esic_number: 'y' } }),
    line('c', { 'BANK ACCOUNT NO': '22 2' }),
    line('d', { 'BANK ACCOUNT NO': '222' }),
  ]);
  assert.deepEqual(codes(out, 'a'), ['no-bank']);
  assert.deepEqual(codes(out, 'b'), ['no-ifsc']);
  assert.deepEqual(codes(out, 'c'), ['dup-bank']);
  assert.match(out.d[0].text, /c/);
});

test('days: none paid (not for a leaver), paid with no attendance', () => {
  const out = reviewAnomalies([
    line('a', { 'PAID DAYS': 0, 'NET PAY': 0 }),
    line('b', { 'PAID DAYS': 0, 'NET PAY': 0 }, { leaver: true }),
    line('c', { 'PRESENT DAYS': 0 }),
    line('d', { 'PRESENT DAYS': '' }),
  ]);
  assert.deepEqual(codes(out, 'a'), ['no-days']);
  assert.equal(out.b, undefined);
  assert.deepEqual(codes(out, 'c'), ['no-attendance']);
  assert.equal(out.d, undefined);
});

test('statutory: PF without UAN, ESIC without number', () => {
  const out = reviewAnomalies([line('a', { 'PF EMPLOYEE': 1200, 'ESIC EMPLOYEE': 90 }, { emp: { ifsc_code: 'X', pf_number: '', esic_number: ' ' } })]);
  assert.deepEqual(codes(out, 'a'), ['no-esic-no', 'no-uan']);
});

test('net pay more than 10% from last month is a warning; within 10% is not', () => {
  const out = reviewAnomalies([line('a', { 'NET PAY': 12000 }), line('b', { 'NET PAY': 17000, 'BANK ACCOUNT NO': '999' }), line('c', { 'NET PAY': 16000, 'BANK ACCOUNT NO': '998' })],
    { prevNet: { a: 18000, b: 18000, c: 18000 } });
  assert.deepEqual(codes(out, 'a'), ['net-jump']);
  assert.match(out.a[0].text, /-33%/);
  assert.equal(out.b, undefined);
  assert.deepEqual(codes(out, 'c'), ['net-jump']);
});

test('net pay change leaves OT and arrears out of both months, and leavers out', () => {
  const prev = { a: { net: 20000, base: 18000 }, b: { net: 18000, base: 18000 } };
  const out = reviewAnomalies([
    // 18,000 + 3,000 OT this month: without OT the same as last month's 18,000.
    line('a', { 'NET PAY': 21000, OVERTIME: 3000 }),
    line('b', { 'NET PAY': 9000, 'BANK ACCOUNT NO': '999' }, { leaver: true }),
  ], { prev });
  assert.equal(out.a, undefined);
  assert.equal(out.b, undefined);
});

test('duplicates: the same employee code or the same name on two lines', () => {
  const out = reviewAnomalies([
    line('a', { 'EMP CODE': 'R9', 'EMPLOYEE NAME': 'Ravi Kumar' }),
    line('b', { 'EMP CODE': 'R9', 'EMPLOYEE NAME': 'Sita', 'BANK ACCOUNT NO': '999' }),
    line('c', { 'EMP CODE': 'R10', 'EMPLOYEE NAME': ' ravi  KUMAR', 'BANK ACCOUNT NO': '998' }),
  ]);
  assert.deepEqual(codes(out, 'a'), ['dup-code', 'dup-name']);
  assert.deepEqual(codes(out, 'b'), ['dup-code']);
  assert.deepEqual(codes(out, 'c'), ['dup-name']);
});

test('bank changed since last month: account or IFSC different from last month\'s payslip', () => {
  const prev = {
    a: { net: 18000, base: 18000, bankAcc: 'OLD-1', ifsc: 'HDFC0001' },
    b: { net: 18000, base: 18000, bankAcc: '999', ifsc: 'SBIN0001' },
    c: { net: 18000, base: 18000, bankAcc: '9 98', ifsc: 'hdfc0001' },
  };
  const out = reviewAnomalies([
    line('a'),
    line('b', { 'BANK ACCOUNT NO': '999', IFSC: 'HDFC0001' }),
    line('c', { 'BANK ACCOUNT NO': '998', IFSC: 'HDFC0001' }),
  ], { prev });
  assert.deepEqual(codes(out, 'a'), ['bank-changed']);
  assert.match(out.a[0].text, /OLD-1/);
  assert.deepEqual(codes(out, 'b'), ['bank-changed']);
  assert.equal(out.b[0].key, 'IFSC');
  assert.equal(out.c, undefined);
});

test('bank changed: a placeholder account last month ("0", "NA") is not a change', () => {
  const prev = { a: { net: 18000, base: 18000, bankAcc: '0', ifsc: '' }, b: { net: 18000, base: 18000, bankAcc: 'NA', ifsc: '' } };
  const out = reviewAnomalies([line('a'), line('b')], { prev });
  assert.deepEqual(out, {});
});

test('draft only: shortfall, retention without date; notes for HR days and late days', () => {
  const out = reviewAnomalies([line('a', { 'LATE DEDUCTION DAYS': 1.5 }, {
    pay: { shortfall: { tds: 100, advance: 0 }, retention: { state: 'no-date' } }, autoDays: 28, hrDays: 30,
  })]);
  assert.deepEqual(codes(out, 'a'), ['hr-days', 'late', 'retention-date', 'shortfall']);
  const counts = anomalyCounts(out);
  assert.equal(counts.warn, 1);
  assert.equal(counts.info, 1);
  assert.equal(counts.error, 0);
});

test('salary changed after processing is an error', () => {
  const out = reviewAnomalies([line('a')], { stale: [{ id: 'a', slipGross: 20000, gross: 22000 }] });
  assert.deepEqual(codes(out, 'a'), ['stale']);
});

test('a line that does not add up is an error; a real sheet line adds up', async () => {
  const { SHEET_FORMULAS, SHEET_TIES, salarySheetRecord } = await import('../../src/lib/raniwalaSheetFormulas.js');
  const { calcRaniwalaPay, raniwalaSlipDetails } = await import('../../src/lib/raniwalaPayroll.js');
  const pay = calcRaniwalaPay({ gross: 20000, paidDays: 30, monthDays: 30, year: 2026, month: 10 });
  const d = raniwalaSlipDetails(pay, { emp: {}, settings: null });
  const rec = salarySheetRecord({ name: 'A', d, totalEarnings: pay.totalEarnings, totalDeductions: pay.totalDeductions, net: pay.netPay },
    { bank: { bankName: 'HDFC Bank', bankAcc: '1' } });
  const opts = { ties: SHEET_TIES, formulas: SHEET_FORMULAS };
  const mk = (record) => ({ id: 'a', name: 'A', leaver: false, record, emp: { ifsc_code: 'X', pf_number: 'U', esic_number: 'E' } });
  assert.equal(reviewAnomalies([mk(rec)], opts).a, undefined);
  const broken = reviewAnomalies([mk({ ...rec, 'NET PAY': rec['NET PAY'] + 100, 'PF EMPLOYER': 1 })], opts);
  assert.deepEqual(broken.a.filter((f) => f.code === 'mismatch').map((f) => f.key).sort(), [
    'EARNED CTC (THIS MONTH)', 'NET PAY', 'PF EMPLOYER',
  ]);
});

test('PF off though compulsory, ESIC off though covered: warnings with the reason; ESIC Yes above the limit: a note', () => {
  const out = reviewAnomalies([
    line('a', { 'BASIC (FULL MONTH)': 15000, 'PF (Y/N)': 'N', 'PF REASON': 'No — set by HR (Master Report import)', 'ESIC (Y/N)': 'N' }),
    line('b', { 'BASIC (FULL MONTH)': 30000, 'PF (Y/N)': 'N', 'ESIC (Y/N)': 'Y' }),
  ]);
  assert.deepEqual(codes(out, 'a'), ['esic-off-covered', 'pf-off-compulsory']);
  assert.match(out.a.find((f) => f.code === 'pf-off-compulsory').text, /Master Report/);
  assert.deepEqual(codes(out, 'b'), ['esic-forced']);
});

test('bank: a placeholder account ("0") is no account, and is not "shared" between employees', () => {
  const out = reviewAnomalies([line('a', { 'BANK ACCOUNT NO': '0' }), line('b', { 'BANK ACCOUNT NO': '0' })]);
  assert.deepEqual(codes(out, 'a'), ['no-bank']);
  assert.deepEqual(codes(out, 'b'), ['no-bank']);
  assert.match(out.a[0].text, /not an account number/);
});

test('bank name: blank, an IFSC code typed in, or a number is flagged', () => {
  const out = reviewAnomalies([
    line('a', { 'BANK NAME': '' }),
    line('b', { 'BANK NAME': 'UTIB0000320' }),
    line('c', { 'BANK NAME': '0' }),
    line('d', { 'BANK NAME': 'Axis Bank' }),
  ]);
  assert.deepEqual(codes(out, 'a'), ['bad-bank-name']);
  assert.match(out.b[0].text, /IFSC code/);
  assert.deepEqual(codes(out, 'c'), ['bad-bank-name']);
  assert.equal(out.d, undefined);
});

test('no IFSC: an HDFC account is paid on the account number, another bank is left out', () => {
  const noIfsc = { ifsc_code: '', pf_number: 'U', esic_number: 'E' };
  const out = reviewAnomalies([
    line('a', { 'BANK NAME': 'HDFC', IFSC: '' }, { emp: noIfsc }),
    line('b', { 'BANK NAME': 'SBI', IFSC: '' }, { emp: noIfsc }),
  ]);
  assert.match(out.a[0].text, /HDFC account, paid on the account number/);
  assert.match(out.b[0].text, /left out of the bank file/);
});
