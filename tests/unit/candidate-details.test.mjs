import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  splitName, composeName, extractFatherName, parseResumeDate, extractAddress, extractEducation,
  extractCandidateDetails, detailsFromAi, mergeDetails, cleanDetails, missingEssentials, joiningPrefill,
} from '../../src/lib/ats/candidateDetails.js';
import { analyzeResume } from '../../src/lib/ats/atsEngine.js';

// Candidate details read from a resume (20261216_1): what the Add Candidate
// form fills in before HR checks it.

const NOW = new Date('2026-12-16T00:00:00Z');

const RESUME_A = `RAHUL KUMAR SHARMA
Mobile: +91 98290 12345 | Email: rahul.sharma@gmail.com

CAREER OBJECTIVE
To work as an accountant in a growing jewellery company.

WORK EXPERIENCE
Accountant - Shree Gems Pvt Ltd, Jaipur          Apr 2021 - Present
Tally Prime, GST returns, TDS, bank reconciliation.
Currently working with Shree Gems Pvt Ltd as Accountant

EDUCATIONAL QUALIFICATION
B.Com | University of Rajasthan, Jaipur | 2020 | 64.5%
12th | Maheshwari Public School | RBSE | 2017 | 78%
10th | Maheshwari Public School | RBSE | 2015 | 81.2%

PERSONAL DETAILS
Father's Name: Mr. Suresh Kumar Sharma
Date of Birth: 14/08/1999
Gender: Male
Marital Status: Unmarried
Languages Known: Hindi, English
Address: 12, Gopalpura Bypass, Jaipur, Rajasthan - 302018

Declaration
I hereby declare that the above information is true.`;

const RESUME_B = `Curriculum Vitae
Name: priya agarwal
Contact: 9001122334
priya.agarwal@yahoo.in

Education
Master of Business Administration (MBA)
Poornima College of Management, Jaipur
2022 - CGPA 7.8/10

Bachelor of Commerce
St. Xavier's College, Jaipur
2020, 72%

Personal Information
D/O Shri Mahesh Agarwal
DOB: 3rd March 2000
Sex: F`;

test('splitName: honorific dropped, first / middle / surname', () => {
  assert.deepEqual(splitName('Mr. rahul kumar sharma'), { first_name: 'Rahul', middle_name: 'Kumar', last_name: 'Sharma' });
  assert.deepEqual(splitName('Priya Agarwal'), { first_name: 'Priya', middle_name: '', last_name: 'Agarwal' });
  assert.deepEqual(splitName('Ramesh'), { first_name: 'Ramesh', middle_name: '', last_name: '' });
  assert.deepEqual(splitName(''), { first_name: '', middle_name: '', last_name: '' });
  assert.equal(composeName({ first_name: 'Rahul', middle_name: '', last_name: 'Sharma' }), 'Rahul Sharma');
});

test("father's name: labelled, S/O / D/O, stops at the next label", () => {
  assert.equal(extractFatherName(RESUME_A), 'Suresh Kumar Sharma');
  assert.equal(extractFatherName(RESUME_B), 'Mahesh Agarwal');
  assert.equal(extractFatherName("Father's Name: Ram Lal Meena Date of Birth: 01/01/1995"), 'Ram Lal Meena');
  assert.equal(extractFatherName('S/O Late Shri Govind Singh'), 'Govind Singh');
  assert.equal(extractFatherName('Son of Mohan Lal'), 'Mohan Lal');
  assert.equal(extractFatherName('Skills: Tally, Excel'), '');
});

test('dates of birth: day first, written several ways; impossible dates and ages refused', () => {
  assert.equal(parseResumeDate('14/08/1999', NOW), '1999-08-14');
  assert.equal(parseResumeDate('03-03-2000', NOW), '2000-03-03');
  assert.equal(parseResumeDate('3rd March 2000', NOW), '2000-03-03');
  assert.equal(parseResumeDate('March 3, 2000', NOW), '2000-03-03');
  assert.equal(parseResumeDate('1998-11-02', NOW), '1998-11-02');
  assert.equal(parseResumeDate('31/02/1999', NOW), '');
  assert.equal(parseResumeDate('01/01/2020', NOW), ''); // 6 years old
});

test('address: city, state and PIN told apart', () => {
  const a = extractAddress(RESUME_A);
  assert.match(a.address, /Gopalpura Bypass/);
  assert.equal(a.city, 'Jaipur');
  assert.equal(a.state, 'Rajasthan');
  assert.equal(a.pincode, '302018');
  assert.deepEqual(extractAddress('Skills: Tally'), { address: '', city: '', state: '', pincode: '' });
});

test('education: one row per line in a table-style resume', () => {
  const rows = extractEducation(RESUME_A, { now: NOW });
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map(({ qualification, institute, board, year, score }) => ({ qualification, institute, board, year, score })),
    [
      { qualification: 'B.Com', institute: 'University of Rajasthan', board: '', year: '2020', score: '64.5%' },
      { qualification: '12th', institute: 'Maheshwari Public School', board: 'RBSE', year: '2017', score: '78%' },
      { qualification: '10th', institute: 'Maheshwari Public School', board: 'RBSE', year: '2015', score: '81.2%' },
    ],
  );
});

test('education: a row spread over several lines is put together', () => {
  const rows = extractEducation(RESUME_B, { now: NOW });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].qualification, 'MBA');
  assert.match(rows[0].institute, /Poornima College of Management/);
  assert.equal(rows[0].year, '2022');
  assert.equal(rows[0].score, '7.8 CGPA');
  assert.equal(rows[1].qualification, 'B.Com');
  assert.match(rows[1].institute, /St\. Xavier's College/);
  assert.equal(rows[1].year, '2020');
  assert.equal(rows[1].score, '72%');
});

test('whole resume: every essential read; experience and contacts come from the ATS reading', () => {
  const parsed = analyzeResume(RESUME_A, { now: NOW });
  const d = extractCandidateDetails(RESUME_A, parsed, { now: NOW });
  assert.equal(d.first_name, 'Rahul');
  assert.equal(d.middle_name, 'Kumar');
  assert.equal(d.last_name, 'Sharma');
  assert.equal(d.father_name, 'Suresh Kumar Sharma');
  assert.equal(d.date_of_birth, '1999-08-14');
  assert.equal(d.gender, 'Male');
  assert.equal(d.marital_status, 'Single');
  assert.equal(d.languages, 'Hindi, English');
  assert.equal(d.city, 'Jaipur');
  assert.equal(d.current_company, 'Shree Gems Pvt Ltd');
  assert.ok(Number(d.experience_years) >= 5);
  assert.equal(d.education.length, 3);
  assert.deepEqual(missingEssentials(d, { email: 'rahul.sharma@gmail.com' }), []);

  const b = extractCandidateDetails(RESUME_B, analyzeResume(RESUME_B, { now: NOW }), { now: NOW });
  assert.equal(b.first_name, 'Priya');
  assert.equal(b.last_name, 'Agarwal');
  assert.equal(b.gender, 'Female');
  assert.equal(b.date_of_birth, '2000-03-03');
});

test('unreadable (scanned) resume gives blanks, not guesses', () => {
  const d = extractCandidateDetails('  \n ', null, { now: NOW });
  assert.equal(d.first_name, '');
  assert.deepEqual(d.education, []);
  assert.deepEqual(missingEssentials(d), ['First name', 'Surname', 'Email or phone', "Father's name", 'Education']);
});

test('AI reading only fills blanks; rule-read and HR-typed values win', () => {
  const ai = {
    name: 'Rahul K Sharma', total_experience_years: 5.5, current_title: 'Senior Accountant',
    personal: {
      first_name: 'Rahul', middle_name: 'K', last_name: 'Sharma', father_name: 'Suresh Sharma', date_of_birth: '1999-08-14',
      gender: 'Male', address: '', city: 'Jaipur', state: 'Rajasthan', pincode: '302018', languages: '', current_company: 'Shree Gems',
      education: [{ qualification: 'B.Com', institute: 'University of Rajasthan', board: '', year: '2020', score: '64.5%' }],
    },
  };
  const fromAi = detailsFromAi(ai, NOW);
  assert.equal(fromAi.current_designation, 'Senior Accountant');
  const hr = { first_name: 'Rahul', last_name: 'Sharma', father_name: 'Suresh Kumar Sharma', education: [] };
  const merged = mergeDetails(hr, fromAi);
  assert.equal(merged.father_name, 'Suresh Kumar Sharma'); // HR's
  assert.equal(merged.middle_name, 'K'); // blank, filled
  assert.equal(merged.education.length, 1); // HR had none
  assert.equal(mergeDetails({ education: [{ qualification: 'MBA' }] }, fromAi).education[0].qualification, 'MBA');
});

test('cleanDetails keeps known keys only, trimmed, and drops empty education rows', () => {
  const c = cleanDetails({ first_name: '  Rahul ', hack: 'x', education: [{ qualification: 'B.Com', extra: 1 }, { qualification: '', institute: '' }] });
  assert.deepEqual(c, { first_name: 'Rahul', education: [{ qualification: 'B.Com', institute: '', board: '', year: '', score: '' }] });
});

test('joining prefill uses the joining form keys (joining__clean_details)', () => {
  const p = joiningPrefill({
    first_name: 'Rahul', last_name: 'Sharma', father_name: 'Suresh', gender: 'Male', date_of_birth: '1999-08-14',
    address: '12 Gopalpura', city: 'Jaipur', current_company: 'Shree Gems', experience_years: '5',
    education: [{ qualification: 'B.Com', institute: 'University of Rajasthan', year: '2020' }],
  }, { email: 'R@X.COM', phone: '+91 98290 12345' });
  assert.deepEqual(p, {
    first_name: 'Rahul', last_name: 'Sharma', father_name: 'Suresh', gender: 'Male', date_of_birth: '1999-08-14',
    phone: '9829012345', personal_email: 'r@x.com', permanent_address: '12 Gopalpura', city: 'Jaipur',
    qualification: 'B.Com', institute: 'University of Rajasthan', passing_year: '2020',
    prev_employer: 'Shree Gems', experience_years: '5',
  });
});

// ── Through a real PDF (pdf.js text extraction, as in the browser) ──────
import { extractResumeText } from '../../src/lib/ats/resumeText.js';

function makePdf(lines) {
  const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = `BT /F1 11 Tf 50 780 Td 14 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}

test('a PDF resume fills the details the same way', async () => {
  const bytes = makePdf([
    'VIKAS KUMAR SAINI', 'vikas.saini@gmail.com 9928012345',
    'Experience', 'Machine Operator at Beta Industries, 03/2019 - 06/2025',
    'Education', 'ITI Fitter | Govt ITI Jaipur | 2018 | 72%', '10th | Adarsh Vidya Mandir | RBSE | 2016 | 64%',
    'Personal Details', "Father's Name: Ramesh Chand Saini", 'Date of Birth: 05-07-2000', 'Gender: Male',
  ]);
  const { text } = await extractResumeText(bytes, { getPdfjs: async () => import('pdfjs-dist/legacy/build/pdf.mjs') });
  const d = extractCandidateDetails(text, analyzeResume(text, { now: NOW }), { now: NOW });
  assert.deepEqual([d.first_name, d.middle_name, d.last_name], ['Vikas', 'Kumar', 'Saini']);
  assert.equal(d.father_name, 'Ramesh Chand Saini');
  assert.equal(d.date_of_birth, '2000-07-05');
  assert.equal(d.gender, 'Male');
  assert.deepEqual(d.education.map((e) => [e.qualification, e.institute, e.year, e.score]), [
    ['ITI', 'Govt ITI Jaipur', '2018', '72%'],
    ['10th', 'Adarsh Vidya Mandir', '2016', '64%'],
  ]);
});
