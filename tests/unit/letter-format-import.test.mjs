import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { importDocxLetterFormat, wordToLetterFormat } from '../../src/lib/letterFormatImport.js';
import { renderLetter, buildLetterFields, unknownPlaceholders } from '../../src/lib/hrLetters.js';

// HR uploads its own letter format as a Word .docx: it becomes the editable
// format, with its blanks turned into employee fields.

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const r = (text, { b, u, i } = {}) => `<w:r>${b || u || i ? `<w:rPr>${b ? '<w:b/>' : ''}${i ? '<w:i/>' : ''}${u ? '<w:u w:val="single"/>' : ''}</w:rPr>` : ''}<w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`;
const p = (runs, { jc, num, style } = {}) => `<w:p>${jc || num || style ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${num ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${num}"/></w:numPr>` : ''}${jc ? `<w:jc w:val="${jc}"/>` : ''}</w:pPr>` : ''}${typeof runs === 'string' ? r(runs) : runs.join('')}</w:p>`;
const tc = (inner) => `<w:tc>${inner || '<w:p/>'}</w:tc>`;
const tbl = (rows, grid = true) => `<w:tbl><w:tblPr>${grid ? '<w:tblStyle w:val="TableGrid"/>' : ''}</w:tblPr>${rows.map((row) => `<w:tr>${row.map(tc).join('')}</w:tr>`).join('')}</w:tbl>`;
const documentXml = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`;
// numId 1 = "1." decimal list, numId 2 = bullets.
const NUMBERING = `<?xml version="1.0"?><w:numbering ${W}>
<w:abstractNum w:abstractNumId="10"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="20"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="20"/></w:num></w:numbering>`;

async function docx(body, { numbering = NUMBERING, header = null } = {}) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('word/document.xml', documentXml(body));
  if (numbering) zip.file('word/numbering.xml', numbering);
  if (header) zip.file('word/header1.xml', `<w:hdr ${W}>${p(header)}</w:hdr>`);
  return zip.generateAsync({ type: 'uint8array' });
}

const BLANK = '____________';

// Laid out like Raniwala's PIP format, with blanks where the details go.
const PIP_FORMAT = [
  p([r('PERFORMANCE IMPROVEMENT PLAN (PIP)', { b: true, u: true })], { jc: 'center' }),
  p(`Date: ${BLANK}`, { jc: 'right' }),
  p([r('Employee Details', { b: true, u: true })]),
  tbl([
    [p([r('Employee Name:', { b: true })]), ''],
    [p([r('Employee ID', { b: true })]), p(BLANK)],
    [p([r('Designation:', { b: true })]), ''],
    [p([r('Department:', { b: true })]), ''],
    [p([r('Reporting Manager:', { b: true })]), ''],
    [p([r('PIP Duration:', { b: true })]), p(`${BLANK} Days`)],
    [p([r('PIP Period:', { b: true })]), p(`${BLANK} to ${BLANK}`)],
  ], false),
  p(`Dear ${BLANK},`),
  p([r(`This letter serves as a formal notification that you are being placed on a ____-day Performance Improvement Plan (PIP) effective from ${BLANK} to ${BLANK}.`, { b: true })]),
  p([r('Areas of Improvement Identified', { b: true })], { num: 1 }),
  p('The following areas have been identified for improvement:'),
  p(BLANK, { num: 2 }),
  p(BLANK, { num: 2 }),
  p(BLANK, { num: 2 }),
  p([r('Expected Improvements and Action Plan', { b: true })], { num: 1 }),
  p('Ownership and Accountability: take responsibility for assigned tasks.', { num: 2 }),
  p(''),
  p(''),
  p(''),
  p([r('For Raniwala Jewellers Pvt. Ltd.', { b: true })]),
  p('Authorised Signatory'),
  p(`Name: ${BLANK}`),
  p(`Designation: ${BLANK}`),
  p(`Date: ${BLANK}`),
  p([r('EMPLOYEE ACKNOWLEDGEMENT', { b: true, u: true })], { jc: 'center' }),
  p('I acknowledge receipt of this Performance Improvement Plan.'),
  p(`Employee Name: ${BLANK}`),
  p(`Employee ID: ${BLANK}`),
  p(`Employee Signature: ${BLANK}`),
  p(`Date: ${BLANK}`),
  p([r('REVIEW RECORD (To be completed by Reporting Manager / HR)', { b: true })]),
  tbl([[p('Review Stage'), p('Review Date'), p('Remarks')], [p('Initial Review'), p(BLANK), p(BLANK)]]),
  p(`Reporting Manager's Signature: ${BLANK}`),
  p(`Date: ${BLANK}`),
].join('');

const count = (s, sub) => s.split(sub).length - 1;

test('PIP format: details table, date, greeting, sentence blanks and the concerns list become fields', async () => {
  const { html, filled, notes } = await importDocxLetterFormat(await docx(PIP_FORMAT), 'pip');

  assert.match(html, /<p style="text-align:center"><strong><u>PERFORMANCE IMPROVEMENT PLAN \(PIP\)<\/u><\/strong><\/p>/);
  assert.match(html, /<p style="text-align:right">Date: \{\{letter_date\}\}<\/p>/);
  // Table: label cell | value cell — the value cell gets the field, the label stays as it was.
  for (const key of ['employee_name', 'employee_id', 'designation', 'department', 'reporting_manager']) {
    assert.match(html, new RegExp(`<td[^>]*><p style="margin:0">\\{\\{${key}\\}\\}</p></td>`), key);
  }
  assert.match(html, /<strong>Employee Name:<\/strong><\/p><\/td>/, 'no field added inside the label cell');
  // | PIP Duration: | ____ Days |  and  | PIP Period: | ____ to ____ |
  assert.match(html, /<strong>PIP Duration:<\/strong><\/p><\/td><td[^>]*><p style="margin:0">\{\{pip_duration_days\}\} Days<\/p>/);
  assert.match(html, /<strong>PIP Period:<\/strong><\/p><\/td><td[^>]*><p style="margin:0">\{\{pip_start\}\} to \{\{pip_end\}\}<\/p>/);
  assert.match(html, /Dear \{\{employee_name\}\},/);
  assert.match(html, /placed on a \{\{pip_duration_days\}\}-day Performance Improvement Plan \(PIP\) effective from \{\{pip_start\}\} to \{\{pip_end\}\}\./);

  // Word's own numbering is kept as text, and runs on across the document.
  assert.match(html, /<strong>1\. Areas of Improvement Identified<\/strong>/);
  assert.match(html, /<strong>2\. Expected Improvements and Action Plan<\/strong>/);
  // The blank bullets under "Areas of Improvement" become the concerns HR types.
  assert.match(html, /identified for improvement:<\/p>\n<div>\{\{performance_concerns\}\}<\/div>\n<p><strong>2\. Expected/);
  assert.match(html, /<ul><li>Ownership and Accountability/);

  // Signature block: the signatory's name and designation, the letter date.
  assert.match(html, /Authorised Signatory<\/p>\n<p>Name: \{\{signatory_name\}\}<\/p>\n<p>Designation: \{\{signatory_designation\}\}<\/p>\n<p>Date: \{\{letter_date\}\}<\/p>/);
  // Acknowledgement: name and ID filled, the employee signs and dates by hand.
  assert.match(html, /<p>Employee Name: \{\{employee_name\}\}<\/p>\n<p>Employee ID: \{\{employee_id\}\}<\/p>\n<p>Employee Signature: _{12}<\/p>\n<p>Date: _{12}<\/p>/);
  // Review record: left for the manager.
  const review = html.slice(html.indexOf('REVIEW RECORD'));
  assert.equal(count(review, '{{'), 0);
  assert.match(review, /Reporting Manager&#39;s Signature: _{12}/);

  // Runs of empty lines shrink to one.
  assert.equal(count(html, '<p><br></p>\n<p><br></p>'), 0);

  assert.deepEqual(unknownPlaceholders(html, 'pip'), []);
  assert.deepEqual(filled, ['Employee Name', 'Employee ID', 'Designation', 'Department', 'Reporting Manager', 'Letter Date',
    'Signatory Name', 'Signatory Designation', 'PIP Duration (days)', 'PIP Start Date', 'PIP End Date', 'Performance Concerns (list)']);
  assert.deepEqual(notes, []);

  // And it fills in completely for an employee.
  const fields = buildLetterFields({
    type: 'pip',
    emp: { first_name: 'Asha', last_name: 'Verma', employee_id: 'RJ-101', designation: 'Sales Executive', department: 'Retail' },
    managerName: 'Ravi Kumar', companyName: 'Raniwala Jewellers Pvt. Ltd.',
    common: { letter_date: '2026-12-09', pip_start: '2026-12-09', pip_duration_days: 30, signatory_name: 'Neha Jain', signatory_designation: 'HR Manager' },
    own: { concerns: 'Sales target missed\nLate reporting' },
  });
  const letter = renderLetter(html, fields);
  assert.equal(count(letter, '{{'), 0);
  assert.match(letter, /Dear Asha Verma,/);
  assert.match(letter, /placed on a 30-day .* from 09\/12\/2026 to 07\/01\/2027\./);
  assert.match(letter, /<div><ul><li>Sales target missed<\/li><li>Late reporting<\/li><\/ul><\/div>/);
  assert.match(letter, /Name: Neha Jain/);
});

test('bracket fields, Word merge fields, labels split over runs, several blanks on one line', async () => {
  const body = [
    p('Dear [Employee Name],'),
    p([r('Your code is '), r('&lt;&lt;Emp Code&gt;&gt;'.replace(/&lt;/g, '<').replace(/&gt;/g, '>')), r(' in the {{department}} team.')]),
    // Complex MERGEFIELD: the field result («Designation») is replaced by the field.
    p([r('Role: '), '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> MERGEFIELD Designation </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>', r('«Designation»'), '<w:r><w:fldChar w:fldCharType="end"/></w:r>']),
    `<w:p><w:fldSimple w:instr=" MERGEFIELD Reporting_Manager "><w:r><w:t>«Reporting_Manager»</w:t></w:r></w:fldSimple></w:p>`,
    // "Employee " and "Name:" in different runs (Word does this all the time), bold label kept.
    p([r('Employee ', { b: true }), r('Name:', { b: true }), r(` ${BLANK}    Employee ID: ${BLANK}`)]),
    p('Salary: {{salary}}'),
    p('[ ] Improvement Satisfactory'),
  ].join('');
  const { html, filled, notes } = await importDocxLetterFormat(await docx(body), 'pip');
  assert.match(html, /<p>Dear \{\{employee_name\}\},<\/p>/);
  assert.match(html, /Your code is \{\{employee_id\}\} in the \{\{department\}\} team\./);
  assert.match(html, /Role: \{\{designation\}\}<\/p>/);
  assert.doesNotMatch(html, /«Designation»/);
  assert.match(html, /<p>\{\{reporting_manager\}\}<\/p>/);
  assert.match(html, /<strong>Employee Name:<\/strong> \{\{employee_name\}\}\u00a0\u00a0\u00a0\u00a0Employee ID: \{\{employee_id\}\}|<strong>Employee Name:<\/strong> \{\{employee_name\}\} +Employee ID: \{\{employee_id\}\}/);
  assert.match(html, /\[ \] Improvement Satisfactory/);
  assert.ok(filled.includes('Employee ID') && filled.includes('Department'));
  assert.ok(notes.some((n) => n.includes('{{salary}}')), 'unknown field is pointed out');
  assert.ok(notes.some((n) => n.includes('Performance Concerns')), 'no place for the concerns is pointed out');
});

test('a filled-in sample is left alone, and nothing is guessed from ordinary text', () => {
  const body = [
    p('Employee Name: Rahul Sharma'),
    p('Date of Joining: ________'),
    p('Please meet HR from Monday.'),
    p('Areas of Improvement'),
    p('Punctuality', { num: 2 }),
  ].join('');
  const { html, notes } = wordToLetterFormat({ documentXml: documentXml(body), numberingXml: NUMBERING }, 'pip');
  assert.match(html, /Employee Name: Rahul Sharma/);
  assert.match(html, /Date of Joining: _{8}/);
  assert.match(html, /<div>\{\{performance_concerns\}\}<\/div>\n<ul><li>Punctuality<\/li><\/ul>/);
  assert.ok(notes.some((n) => /already lists some points/.test(n)));
});

test('attendance warning: period, counts and reply-by', () => {
  const body = [
    p(`Period: from ${BLANK} to ${BLANK}`),
    tbl([[p('Absent Days'), p('')], [p('Late Arrivals'), p('')], [p('Mispunch'), p('')]]),
    p(`Please reply in writing by ${BLANK}.`),
    p('Attendance Details'),
    p(BLANK, { num: 2 }),
  ].join('');
  const { html } = wordToLetterFormat({ documentXml: documentXml(body), numberingXml: NUMBERING }, 'attendance_warning');
  assert.match(html, /Period: from \{\{period_from\}\} to \{\{period_to\}\}/);
  assert.match(html, /\{\{absent_days\}\}/);
  assert.match(html, /\{\{late_days\}\}/);
  assert.match(html, /\{\{mispunch_days\}\}/);
  assert.match(html, /reply in writing by \{\{reply_by\}\}\./);
  assert.match(html, /<div>\{\{attendance_details\}\}<\/div>/);
});

test('header, pictures and wrong files', async () => {
  const pic = '<w:p><w:r><w:drawing/></w:r></w:p>';
  const res = await importDocxLetterFormat(await docx(pic + p('Hello'), { header: 'Raniwala Jewellers' }), 'pip');
  assert.ok(res.notes.some((n) => /1 picture/.test(n)));
  assert.ok(res.notes.some((n) => /header and footer/.test(n)));

  await assert.rejects(() => importDocxLetterFormat(new TextEncoder().encode('%PDF-1.4 hello'), 'pip'), /not a \.docx/);
  const zip = new JSZip();
  zip.file('hello.txt', 'hi');
  await assert.rejects(async () => importDocxLetterFormat(await zip.generateAsync({ type: 'uint8array' }), 'pip'), /not a Word document/);
});

test('text is escaped: a format cannot carry markup into the letter', () => {
  const { html } = wordToLetterFormat({ documentXml: documentXml(p('<script>alert(1)</script> & co')) }, 'pip');
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; co/);
  assert.doesNotMatch(html, /<script/);
});
