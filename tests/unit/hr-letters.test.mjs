import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderLetter, buildLetterFields, validateBatch, summarizeAttendance, attendanceDetailsHtml,
  concernLines, concernsHtml, fmtLetterDate, pipEndDate, isRealEmail, unknownPlaceholders,
  DEFAULT_TEMPLATES, LETTER_FIELDS, letterheadFor, letterCompanyName, printableLetterHtml,
  COMPANY_TEMPLATES, defaultTemplateFor, ISSUABLE_TYPE_KEYS, LETTER_GROUPS, LETTER_TYPES, isWarningType, isoFromLetterDate, daysBetween, pipFormatHasOldParts,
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
  assert.ok(topLevelBlocks(DEFAULT_TEMPLATES.pip).length > 20);
  assert.ok(topLevelBlocks(DEFAULT_TEMPLATES.pip_review).length > 15);
});

// 14 Dec 2026: PIP letter without acknowledgement / review record, the PIP
// Review Record for the reporting manager, First and Final Warning letters.

test('PIP letter to the employee has no acknowledgement form or review record', () => {
  const html = DEFAULT_TEMPLATES.pip;
  assert.doesNotMatch(html, /EMPLOYEE ACKNOWLEDGEMENT/);
  assert.doesNotMatch(html, /REVIEW RECORD|Final Assessment|Reporting Manager's Remarks/);
  assert.doesNotMatch(html, /Please sign below/);
  assert.match(html, /For \{\{company_name\}\}/);
  assert.equal(pipFormatHasOldParts(html), false);
  assert.equal(pipFormatHasOldParts('<p>EMPLOYEE  ACKNOWLEDGEMENT</p>'), true);
});

test('PIP Review Record: for the manager, filled from the PIP', () => {
  const fields = buildLetterFields({
    type: 'pip_review', emp, managerName: 'Ravi Kumar', companyName: 'Raniwala Jewellers Pvt. Ltd.',
    common: { letter_date: '2026-12-20', review_stage: 'Mid-Period Review', review_by: '2026-12-27' },
    own: { pip: { start: '2026-12-08', end: '2027-01-06', letterDate: '2026-12-07' }, concerns: 'Missed targets' },
  });
  assert.equal(fields.pip_duration_days, '30');
  const html = renderLetter(DEFAULT_TEMPLATES.pip_review, fields);
  assert.doesNotMatch(html, /\{\{/);
  assert.match(html, /Dear Ravi Kumar,/);
  assert.match(html, /PIP Review Record – Mid-Period Review/);
  assert.match(html, /from 08\/12\/2026 to 06\/01\/2027/);
  assert.match(html, /by <strong>27\/12\/2026<\/strong>/);
  assert.match(html, /07\/12\/2026/);
  assert.match(html, /REVIEW RECORD/);
  assert.match(html, /<li>Missed targets<\/li>/);
  assert.equal(LETTER_TYPES.pip_review.toManager, true);
  // No manager, no review.
  assert.match(validateBatch({ type: 'pip_review', common: { letter_date: 'x', review_stage: 'Final Review' }, employees: [emp], own: { e1: {} } })[0], /No reporting manager .* Asha Verma/);
  assert.deepEqual(validateBatch({ type: 'pip_review', common: { letter_date: 'x', review_stage: 'Final Review' }, employees: [emp], own: { e1: { recipient: 'm1' } } }), []);
});

test('Verbal and Written Warning letters (general formats)', () => {
  const common = { letter_date: '2026-12-14', period_from: '2026-12-01', period_to: '2026-12-13', reply_by: '2026-12-17' };
  const own = { absent: 2, late: 3, mispunch: 0, halfDay: 0, verbalWarning: '2026-11-05' };
  const first = renderLetter(DEFAULT_TEMPLATES.warning_first, buildLetterFields({ type: 'warning_first', emp, companyName: 'X', common, own }));
  assert.doesNotMatch(first, /\{\{/);
  assert.match(first, /verbal warning was given to you on 05\/11\/2026/);
  const final = renderLetter(DEFAULT_TEMPLATES.warning_final, buildLetterFields({ type: 'warning_final', emp, companyName: 'X', common, own }));
  assert.doesNotMatch(final, /\{\{/);
  assert.match(final, /FINAL WARNING LETTER/);
  assert.match(final, /verbal warning on 05\/11\/2026/);
  // The verbal warning date is needed for both.
  assert.deepEqual(validateBatch({ type: 'warning_final', common, employees: [emp], own: { e1: {} } }), ['Set the verbal warning date for: Asha Verma.']);
  assert.deepEqual(validateBatch({ type: 'warning_first', common, employees: [emp], own: { e1: { verbalWarning: '2026-12-01' } } }), []);
  assert.deepEqual(validateBatch({ type: 'warning_final', common: { ...common, period_to: '2026-11-01' }, employees: [emp], own: { e1: { verbalWarning: 'x' } } }), ['The attendance period ends before it starts.']);
});

test("Raniwala's Verbal and Written Warning formats are its defaults", () => {
  assert.equal(defaultTemplateFor('warning_first', 'raniwala'), COMPANY_TEMPLATES.raniwala.warning_first);
  assert.equal(defaultTemplateFor('warning_first', null), DEFAULT_TEMPLATES.warning_first);
  assert.equal(defaultTemplateFor('pip', 'raniwala'), DEFAULT_TEMPLATES.pip);
  const common = { letter_date: '2026-12-14', period_from: '2026-12-01', period_to: '2026-12-13', reply_by: '2026-12-17', signatory_name: 'Neha', signatory_designation: 'HR Manager' };
  const own = { absent: 1, late: 5, mispunch: 0, halfDay: 0, verbalWarning: '2026-12-10', detailsHtml: '<ul><li>Late arrival: 1 Dec</li></ul>' };
  const companyName = 'Raniwala Jewellers Pvt. Ltd.';
  for (const type of ['warning_first', 'warning_final']) {
    assert.deepEqual(unknownPlaceholders(COMPANY_TEMPLATES.raniwala[type], type), [], type);
  }
  const verbal = renderLetter(COMPANY_TEMPLATES.raniwala.warning_first, buildLetterFields({ type: 'warning_first', emp, managerName: 'Ravi Kumar', companyName, common, own }));
  assert.doesNotMatch(verbal, /\{\{|> __________</);
  assert.match(verbal, /VERBAL WARNING LETTER \(FIRST WARNING\)/);
  assert.match(verbal, /Subject: First Warning \(Verbal\) for Irregular Attendance/);
  assert.match(verbal, /A verbal warning was given to you on 10\/12\/2026, as your late arrivals exceeded 3 in a month, and this letter records it\./);
  assert.match(verbal, /Late Arrival \/ Early Departure Policy/);
  assert.match(verbal, /Every additional late is marked as a half day and deducted accordingly/);
  assert.match(verbal, /Repeated occurrences may also lead to a written warning and disciplinary action\./);
  assert.match(verbal, /receipt of this Verbal Warning Letter/);
  const written = renderLetter(COMPANY_TEMPLATES.raniwala.warning_final, buildLetterFields({ type: 'warning_final', emp, managerName: 'Ravi Kumar', companyName, common, own }));
  assert.doesNotMatch(written, /\{\{|> __________</);
  assert.match(written, /ATTENDANCE WARNING LETTER/);
  assert.match(written, /Subject: Warning Letter for Irregular Attendance/);
  assert.match(written, /Your late arrivals have exceeded 3 in a month\. A verbal warning on this matter was given to you on 10\/12\/2026\./);
  assert.match(written, /up to and including termination of employment/);
  assert.match(written, /For Raniwala Jewellers Pvt\. Ltd\./);
});

test('letter types: the old single warning is not issued any more but still known', () => {
  assert.deepEqual(ISSUABLE_TYPE_KEYS, ['pip', 'pip_review', 'warning_first', 'warning_final']);
  assert.deepEqual(LETTER_GROUPS.flatMap((g) => g.types), ISSUABLE_TYPE_KEYS);
  assert.ok(LETTER_TYPES.attendance_warning.legacy);
  assert.ok(['attendance_warning', 'warning_first', 'warning_final'].every(isWarningType));
  assert.equal(isWarningType('pip'), false);
  assert.equal(isoFromLetterDate('07/12/2026'), '2026-12-07');
  assert.equal(isoFromLetterDate('2026-12-07'), '');
  assert.equal(daysBetween('2026-12-08', '2027-01-06'), 29);
});
