import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderLetter, buildLetterFields, validateBatch, summarizeAttendance, attendanceDetailsHtml,
  concernLines, concernsHtml, fmtLetterDate, pipEndDate, isRealEmail, unknownPlaceholders,
  DEFAULT_TEMPLATES, LETTER_FIELDS, letterheadFor, letterCompanyName, printableLetterHtml,
} from '../../src/lib/hrLetters.js';

// HR Letters (20261207_1): Attendance Warning Letter and PIP.

const emp = { id: 'e1', first_name: 'Asha', middle_name: '', last_name: 'Verma', employee_id: 'RJ-101', designation: 'Sales Executive', department: 'Retail', email: 'asha@example.com' };

test('dates: DD/MM/YYYY and the PIP end date counts the start day', () => {
  assert.equal(fmtLetterDate('2026-12-07'), '07/12/2026');
  assert.equal(fmtLetterDate(''), '');
  assert.equal(pipEndDate('2026-12-07', 30), '2027-01-05');
  assert.equal(pipEndDate('2026-02-01', 28), '2026-02-28');
  assert.equal(pipEndDate('', 30), '');
});

test('renderLetter: fills fields, escapes text, keeps list HTML, blanks empties, leaves typos visible', () => {
  const out = renderLetter('<p>{{employee_name}} / {{designation}} / {{missing_one}} / {{department}}</p>{{performance_concerns}}', {
    employee_name: 'A <b>B</b>', designation: '', department: 'R&D', performance_concerns: '<ul><li>x</li></ul>',
  });
  assert.equal(out, '<p>A &lt;b&gt;B&lt;/b&gt; / __________ / {{missing_one}} / R&amp;D</p><ul><li>x</li></ul>');
});

test('concerns: one per line, bullets and numbers stripped, escaped', () => {
  assert.deepEqual(concernLines('1. Late reports\n- Low sales\n\n  • Rude <to> customers  '), ['Late reports', 'Low sales', 'Rude <to> customers']);
  assert.equal(concernsHtml('a\nb'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(concernsHtml('  \n '), '');
});

test('PIP letter for one employee: every placeholder of the format is filled', () => {
  const fields = buildLetterFields({
    type: 'pip', emp, managerName: 'Ravi Kumar', companyName: 'Raniwala Jewellers Pvt. Ltd.',
    common: { letter_date: '2026-12-07', pip_start: '2026-12-08', pip_duration_days: 30, signatory_name: 'Neha', signatory_designation: 'HR Manager' },
    own: { concerns: 'Missed targets\nLate reports' },
  });
  assert.equal(fields.employee_name, 'Asha Verma');
  assert.equal(fields.pip_end, '06/01/2027');
  const html = renderLetter(DEFAULT_TEMPLATES.pip, fields);
  assert.doesNotMatch(html, /\{\{/);
  assert.match(html, /Dear Asha Verma,/);
  assert.match(html, /placed on a 30-day Performance Improvement Plan \(PIP\) effective from 08\/12\/2026 to 06\/01\/2027/);
  assert.match(html, /<li>Missed targets<\/li><li>Late reports<\/li>/);
  assert.match(html, /For Raniwala Jewellers Pvt\. Ltd\./);
  assert.match(html, /Ravi Kumar/);
});

test('Attendance warning letter: counts and dates are filled', () => {
  const rows = [
    { date: '2026-11-03', status: 'Absent' }, { date: '2026-11-04', status: 'Late' },
    { date: '2026-11-04', status: 'Late' }, // duplicate row, counted once
    { date: '2026-11-10', status: 'Mispunch' }, { date: '2026-11-11', status: 'Present' },
    { date: '2026-11-12', status: 'Half Day' }, { date: '2026-12-01', status: 'Absent' }, // outside the period
  ];
  const s = summarizeAttendance(rows, '2026-11-01', '2026-11-30');
  assert.deepEqual([s.absent, s.late, s.mispunch, s.halfDay], [1, 1, 1, 1]);
  assert.equal(attendanceDetailsHtml(s), '<ul><li><strong>Absent:</strong> 3 Nov</li><li><strong>Late arrival:</strong> 4 Nov</li><li><strong>Mispunch:</strong> 10 Nov</li><li><strong>Half day:</strong> 12 Nov</li></ul>');
  assert.equal(attendanceDetailsHtml(summarizeAttendance([], '2026-11-01', '2026-11-30')), '');

  const fields = buildLetterFields({
    type: 'attendance_warning', emp, companyName: 'X Ltd',
    common: { letter_date: '2026-12-07', period_from: '2026-11-01', period_to: '2026-11-30', reply_by: '2026-12-10' },
    own: { absent: 1, late: '', mispunch: 1, halfDay: 0.5, detailsHtml: attendanceDetailsHtml(s) },
  });
  const html = renderLetter(DEFAULT_TEMPLATES.attendance_warning, fields);
  assert.doesNotMatch(html, /\{\{/);
  assert.match(html, /from 01\/11\/2026 to 30\/11\/2026/);
  assert.match(html, /Late arrivals<\/td><td style="text-align:center">0</);
  assert.match(html, /Half days<\/td><td style="text-align:center">0.5</);
  assert.match(html, /by 10\/12\/2026/);
});

test('default formats only use fields their letter type fills', () => {
  for (const type of Object.keys(DEFAULT_TEMPLATES)) {
    assert.deepEqual(unknownPlaceholders(DEFAULT_TEMPLATES[type], type), [], type);
    assert.ok(LETTER_FIELDS[type].length > 5);
  }
  assert.deepEqual(unknownPlaceholders('{{employee_name}} {{period_from}}', 'pip'), ['period_from']);
});

test('validateBatch: what stops a batch', () => {
  assert.deepEqual(validateBatch({ type: 'pip', common: { letter_date: 'x', pip_start: 'y', pip_duration_days: 30 }, employees: [emp], own: { e1: { concerns: 'a' } } }), []);
  const errs = validateBatch({ type: 'pip', common: { letter_date: '', pip_start: '', pip_duration_days: 0 }, employees: [emp], own: {} });
  assert.equal(errs.length, 4);
  assert.match(errs[3], /Asha Verma/);
  assert.deepEqual(validateBatch({ type: 'attendance_warning', common: { letter_date: 'x', period_from: '2026-11-30', period_to: '2026-11-01' }, employees: [emp], own: {} }),
    ['The attendance period ends before it starts.']);
  assert.deepEqual(validateBatch({ type: 'attendance_warning', common: { letter_date: 'x', period_from: 'a', period_to: 'b' }, employees: [], own: {} }),
    ['Select at least one employee.']);
});

test('email: phone-only logins have no real address', () => {
  assert.equal(isRealEmail('asha@example.com'), true);
  assert.equal(isRealEmail('p9876543210@phone.crewcore.internal'), false);
  assert.equal(isRealEmail(''), false);
  assert.equal(isRealEmail(null), false);
});

test('letterhead: Raniwala gets its own, with the legal name', () => {
  assert.equal(letterheadFor({ company_name: 'Raniwala' }), 'raniwala');
  assert.equal(letterCompanyName({ company_name: 'Raniwala' }), 'Raniwala Jewellers Pvt. Ltd.');
  assert.equal(letterheadFor({ company_name: 'Acme' }), null);
  assert.equal(letterCompanyName({ company_name: 'Acme' }), 'Acme');
  const page = printableLetterHtml({ bodyHtml: '<p>Hi</p>', letterhead: 'raniwala', title: 'T', assetBase: 'https://x.in' });
  assert.match(page, /https:\/\/x\.in\/letterheads\/raniwala-a4\.png/);
  assert.match(page, /<p>Hi<\/p>/);
  assert.doesNotMatch(printableLetterHtml({ bodyHtml: '', letterhead: null }), /<img/);
});

test('topLevelBlocks: one printed row per block, inline text kept together', async () => {
  const { topLevelBlocks } = await import('../../src/lib/hrLetters.js');
  assert.deepEqual(
    topLevelBlocks('<h2>A</h2>\n<p>b<br>c</p>loose <b>x</b> y<hr><ul><li>1</li></ul><div><p>in</p></div>'),
    ['<h2>A</h2>', '<p>b<br>c</p>', 'loose <b>x</b> y', '<hr>', '<ul><li>1</li></ul>', '<div><p>in</p></div>'],
  );
  // The whole PIP format splits into its paragraphs, lists and tables.
  assert.ok(topLevelBlocks(DEFAULT_TEMPLATES.pip).length > 30);
});
