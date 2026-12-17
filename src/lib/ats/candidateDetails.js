// Candidate details read from a resume — what HR needs to move a candidate
// on: name split into first / middle / surname, father's name, date of
// birth, gender, address, every education row (degree, college, year,
// marks) and current job. Pure, no network: the same resume always gives
// the same details, and the optional AI reading (ats_ai) only fills what
// the rules could not read. HR checks and corrects everything on the Add
// Candidate form before it is saved on referrals.candidate_details
// (20261216_1).

import { cleanText, splitSections, qualificationOf, guessName } from './atsEngine.js';

/** Keys of referrals.candidate_details, in form order. Email / phone live on the referral itself. */
export const DETAIL_KEYS = [
  'first_name', 'middle_name', 'last_name', 'father_name', 'date_of_birth', 'gender', 'marital_status',
  'alt_phone', 'address', 'city', 'state', 'pincode', 'languages',
  'experience_years', 'current_company', 'current_designation', 'current_ctc', 'expected_ctc', 'notice_period',
  'linkedin',
];
export const EDUCATION_KEYS = ['qualification', 'institute', 'board', 'year', 'score'];
export const GENDERS = ['Male', 'Female', 'Other'];
export const MARITAL_STATUSES = ['Single', 'Married', 'Divorced', 'Widowed'];
const MAX_EDUCATION = 8;

const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana',
  'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
  'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana',
  'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Delhi', 'Jammu and Kashmir', 'Ladakh',
  'Chandigarh', 'Puducherry',
];

const HONORIFIC = /^(?:mr|mrs|ms|miss|dr|shri|sri|smt|kumari|km|late|sh)\.?\s+/i;
// A value typed on the same line as the next label ("Father's Name: X Date of Birth: …") stops there.
const NEXT_LABEL = /\s+(?:mother'?s?|date of birth|d\.?\s?o\.?\s?b|dob|gender|sex|nationality|marital|religion|caste|category|address|phone|mobile|contact|e-?mail|language|hobbies|blood|age|height|weight|pin|permanent|correspondence|current|father'?s?)\b.*$/i;

const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s.'-])([a-z])/g, (_, p, c) => p + c.toUpperCase());
const tidy = (s, max = 150) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** "Mr. Rahul Kumar Sharma" → { first_name: 'Rahul', middle_name: 'Kumar', last_name: 'Sharma' } */
export function splitName(full) {
  const words = tidy(full, 120).replace(HONORIFIC, '').replace(/[^A-Za-z .'-]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return { first_name: '', middle_name: '', last_name: '' };
  const tc = words.map(titleCase);
  if (tc.length === 1) return { first_name: tc[0], middle_name: '', last_name: '' };
  return { first_name: tc[0], middle_name: tc.slice(1, -1).join(' '), last_name: tc[tc.length - 1] };
}

/** First / middle / last back into one display name. */
export function composeName(d) {
  return [d?.first_name, d?.middle_name, d?.last_name].map((x) => tidy(x, 60)).filter(Boolean).join(' ');
}

function personName(raw) {
  const v = tidy(raw, 80).replace(NEXT_LABEL, '').replace(HONORIFIC, '').replace(HONORIFIC, '').replace(/[^A-Za-z .']/g, ' ').replace(/\s+/g, ' ').trim();
  const words = v.split(' ').filter(Boolean);
  if (!words.length || words.length > 5 || v.length < 3) return '';
  return titleCase(v.replace(/\.$/, ''));
}

/** Father's name from "Father's Name: …", "F/O …", "S/O …", "Son of …". */
export function extractFatherName(text) {
  const t = cleanText(text);
  const patterns = [
    /father'?s?\s*(?:'s)?\s*name\s*[:\-–.]?\s*([^\n]{3,80})/i,
    /(?:^|\n|\s)(?:f\/o|s\/o|d\/o|f\.o\.|s\.o\.)\s*[:\-–.]?\s*([^\n]{3,80})/i,
    /\b(?:son|daughter)\s+of\s*[:\-–]?\s*([^\n]{3,80})/i,
    /(?:^|\n)\s*father\s*[:\-–]\s*([^\n]{3,80})/i,
  ];
  for (const re of patterns) {
    const m = t.match(re);
    const name = m ? personName(m[1]) : '';
    if (name) return name;
  }
  return '';
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad2 = (n) => String(n).padStart(2, '0');

/** A date as written on an Indian resume (day first) → YYYY-MM-DD, or ''. */
export function parseResumeDate(raw, now = new Date()) {
  const s = tidy(raw, 40).toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  let d; let m; let y;
  let x = s.match(/^(\d{1,2})[\s/.-]+(\d{1,2})[\s/.-]+((?:19|20)\d{2})/);
  if (x) { [d, m, y] = [Number(x[1]), Number(x[2]), Number(x[3])]; }
  if (!x) {
    x = s.match(/^(\d{1,2})[\s/.,-]*([a-z]{3,9})\.?[\s/.,-]+((?:19|20)\d{2})/);
    if (x && MONTHS[x[2].slice(0, 3)]) { [d, m, y] = [Number(x[1]), MONTHS[x[2].slice(0, 3)], Number(x[3])]; } else x = null;
  }
  if (!x) {
    x = s.match(/^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+((?:19|20)\d{2})/);
    if (x && MONTHS[x[1].slice(0, 3)]) { [d, m, y] = [Number(x[2]), MONTHS[x[1].slice(0, 3)], Number(x[3])]; } else x = null;
  }
  if (!x) {
    x = s.match(/^((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})/);
    if (x) { [y, m, d] = [Number(x[1]), Number(x[2]), Number(x[3])]; }
  }
  if (!x) return '';
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
  // A birth date: 14 to 75 years ago.
  const age = now.getFullYear() - y;
  if (age < 14 || age > 75) return '';
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function extractDob(t, now) {
  const m = t.match(/(?:date\s*of\s*birth|d\.?\s?o\.?\s?b\.?|birth\s*date|born\s*on)\s*[:\-–.]?\s*([^\n]{6,30})/i);
  return m ? parseResumeDate(m[1], now) : '';
}

function extractGender(t) {
  const m = t.match(/\b(?:gender|sex)\s*[:\-–.]?\s*(male|female|other|m|f)\b/i);
  if (!m) return '';
  const g = m[1].toLowerCase();
  return g.startsWith('f') ? 'Female' : g.startsWith('m') ? 'Male' : 'Other';
}

function extractMarital(t) {
  const m = t.match(/marital\s*status\s*[:\-–.]?\s*(single|unmarried|married|divorced|widowed)/i);
  if (!m) return '';
  const v = m[1].toLowerCase();
  return v === 'unmarried' ? 'Single' : titleCase(v);
}

function extractLanguages(t) {
  const m = t.match(/languages?\s*(?:known)?\s*[:\-–]\s*([^\n]{2,120})/i);
  if (!m) return '';
  return tidy(m[1].replace(/\s+(?:hobbies|interests|declaration|nationality|marital|gender|date of birth|address)\b.*$/i, ''), 120);
}

/** Address line (with city / state / PIN where they can be told apart). */
export function extractAddress(text) {
  const t = cleanText(text);
  const m = t.match(/(?:permanent\s+|current\s+|residential\s+|correspondence\s+|present\s+|postal\s+)?address\s*(?:for\s+correspondence)?\s*[:\-–]\s*([^\n]{5,200})(?:\n([^\n:]{3,120}))?/i);
  if (!m) return { address: '', city: '', state: '', pincode: '' };
  let address = m[1];
  // A short second line with the PIN or a state belongs to the address.
  if (m[2] && (/\b\d{6}\b/.test(m[2]) || INDIAN_STATES.some((s) => m[2].toLowerCase().includes(s.toLowerCase())))) address += `, ${m[2]}`;
  address = tidy(address.replace(/\s+(?:phone|mobile|e-?mail|contact)\b.*$/i, ''), 300);
  const pin = (address.match(/\b(\d{3}\s?\d{3})\b/) || [])[1]?.replace(/\s/g, '') || '';
  const state = INDIAN_STATES.find((s) => new RegExp(`\\b${s.replace(/ /g, '\\s+')}\\b`, 'i').test(address)) || '';
  let city = '';
  const parts = address.split(/,|\s-\s/).map((p) => p.replace(/\b\d{3}\s?\d{3}\b/, '').replace(/[()]/g, '').trim()).filter(Boolean);
  const stateIdx = state ? parts.findIndex((p) => p.toLowerCase().includes(state.toLowerCase())) : -1;
  const cand = stateIdx > 0 ? parts[stateIdx - 1] : parts.length >= 2 ? parts[parts.length - 1] : '';
  if (cand && /^[A-Za-z .]{3,30}$/.test(cand) && !(state && cand.toLowerCase() === state.toLowerCase())) city = titleCase(cand);
  return { address, city, state, pincode: pin };
}

function extractCurrentJob(t) {
  // Labels in any case ("Currently working with", "CURRENT COMPANY:"); the company itself starts with a capital.
  const company = (t.match(/(?:[Cc]urrent(?:ly)?\s+(?:[Ww]orking\s+)?(?:with|at|in)|[Pp]resent\s+(?:[Cc]ompany|[Ee]mployer|[Oo]rgani[sz]ation)\s*[:\-–]?|(?:CURRENT|[Cc]urrent)\s+(?:COMPANY|EMPLOYER|[Cc]ompany|[Ee]mployer|[Oo]rgani[sz]ation)\s*[:\-–]|(?:ORGANI[SZ]ATION|[Oo]rgani[sz]ation)\s*[:\-–])\s*([A-Z][A-Za-z0-9&.,()' -]{2,80})/) || [])[1] || '';
  const designation = (t.match(/(?:current\s+)?designation\s*[:\-–]\s*([^\n]{2,60})/i) || [])[1] || '';
  return {
    current_company: tidy(company.replace(/\s+(?:as|since|from|designation)\b.*$/i, '').replace(/[,.]$/, ''), 120),
    current_designation: tidy(designation.replace(/\s+(?:since|from|at)\b.*$/i, ''), 80),
  };
}

const INSTITUTE_RE = /\b(university|college|institute|institution|vidyalaya|vidyapeeth|vidyapith|mahavidyalaya|school|academy|polytechnic|iti|campus|iit|nit|iim|mandir|niketan|gurukul|convent|sansthan)\b/i;
const BOARD_RE = /\b(cbse|icse|isc|rbse|bser|nios|mp board|up board|state board|central board[^,|]*|board of [^,|]*|[a-z]+ board of (?:secondary|higher secondary) education)\b/i;
const YEAR_RE = /\b(19[6-9]\d|20[0-4]\d)\b/g;
const HAS_YEAR = /\b(19[6-9]\d|20[0-4]\d)\b/;

function scoreOf(line) {
  let m = line.match(/(\d{1,2}(?:\.\d{1,2})?)\s*%/);
  if (m) return `${m[1]}%`;
  m = line.match(/(?:percentage|marks|aggregate)\s*[:\-–]?\s*(\d{1,2}(?:\.\d{1,2})?)\b/i);
  if (m) return `${m[1]}%`;
  m = line.match(/(?:c\.?g\.?p\.?a|s\.?g\.?p\.?a|gpa)\s*[:\-–]?\s*(\d{1,2}(?:\.\d{1,2})?)(?:\s*\/\s*(\d{1,2}))?/i)
    || line.match(/(\d(?:\.\d{1,2})?)(?:\s*\/\s*(10))?\s*(?:c\.?g\.?p\.?a|gpa)\b/i);
  if (m && Number(m[1]) <= 10) return `${m[1]} CGPA`;
  m = line.match(/\b(first|second|third)\s+division\b/i);
  return m ? `${titleCase(m[1])} Division` : '';
}

function instituteOf(line) {
  const parts = line.split(/\s*[|,;]\s*|\s+-\s+|\s+(?:from|at)\s+/i).map((p) => p.trim()).filter(Boolean);
  let hit = parts.find((p) => INSTITUTE_RE.test(p) && !qualificationOnly(p));
  // A table row ("12th | Adarsh Vidya Mandir | RBSE | 2016 | 64%"): the column that is not
  // the degree, board, year or marks is the school, whatever it is called.
  if (!hit && /\|/.test(line) && parts.length >= 3) {
    hit = parts.find((p) => p.length >= 4 && /^[A-Za-z][A-Za-z .'&()-]+$/.test(p)
      && !qualificationOf(p) && !BOARD_RE.test(p) && !scoreOf(p) && !/^(?:percentage|marks|cgpa|year|board|university|institute|degree|class)$/i.test(p));
  }
  return hit ? tidy(hit.replace(/\(?\b(19|20)\d{2}\b\)?/g, '').replace(/\d{1,2}(\.\d+)?\s*%/g, '').replace(/[\s,.-]+$/, ''), 120) : '';
}
// "B.Com" alone is a degree, not a college — but "Commerce College" is a college.
const qualificationOnly = (p) => p.length < 14 && !!qualificationOf(p) && !/college|university|school|institute/i.test(p);

function boardOf(line) {
  const m = line.match(BOARD_RE);
  return m ? tidy(m[1].toUpperCase().length <= 5 ? m[1].toUpperCase() : titleCase(m[1]), 80) : '';
}

function yearOf(line, now) {
  const years = (line.match(YEAR_RE) || []).map(Number).filter((y) => y <= now.getFullYear() + 4);
  return years.length ? String(Math.max(...years)) : '';
}

/**
 * Every education row on the resume: degree, college/school, board or
 * university, passing year and marks. A row that spreads over several lines
 * (degree on one, college on the next, year and % below) is put together;
 * a new degree starts a new row.
 */
export function extractEducation(text, { now = new Date() } = {}) {
  const t = cleanText(text);
  const sections = splitSections(t);
  const edu = sections.filter((s) => s.key === 'education');
  const scope = edu.length ? edu.map((s) => t.slice(s.start, s.end)).join('\n') : t;
  const lines = scope.split('\n').map((l) => l.replace(/^[•\-*>\s]+/, '').trim()).filter(Boolean);
  const rows = [];
  let current = null;
  let carry = null; // a college line seen before its degree
  for (const line of lines) {
    if (line.length > 220) continue;
    const q = qualificationOf(line);
    // Outside an Education section, only lines that look like a course count.
    if (!edu.length && q && !(INSTITUTE_RE.test(line) || HAS_YEAR.test(line) || /%|cgpa|board/i.test(line))) continue;
    if (q) {
      if (rows.length >= MAX_EDUCATION) break;
      current = {
        qualification: q.label === 'Graduate' || q.label === 'Post Graduate' ? tidy(line.split(/[|,;]|\s+-\s+|\s+from\s+/i)[0], 80) : q.label,
        institute: instituteOf(line) || carry?.institute || '',
        board: boardOf(line) || carry?.board || '',
        year: yearOf(line, now) || carry?.year || '',
        score: scoreOf(line) || carry?.score || '',
        level: q.level,
      };
      carry = null;
      if (rows.some((r) => r.qualification === current.qualification && r.year === current.year)) { current = null; continue; }
      rows.push(current);
      continue;
    }
    const info = { institute: instituteOf(line) || (INSTITUTE_RE.test(line) && line.length <= 120 ? tidy(line, 120) : ''), board: boardOf(line), year: yearOf(line, now), score: scoreOf(line) };
    if (!info.institute && !info.board && !info.year && !info.score) continue;
    if (current) {
      // Fill what the current row is missing; a second college means the next row has begun.
      if (info.institute && current.institute) { carry = info; current = null; continue; }
      for (const k of ['institute', 'board', 'year', 'score']) if (!current[k] && info[k]) current[k] = info[k];
    } else if (edu.length) {
      carry = { ...(carry || {}), ...Object.fromEntries(Object.entries(info).filter(([, v]) => v)) };
    }
  }
  return rows.map(({ level, ...r }) => ({ ...r, level }));
}

/**
 * All the candidate details a resume gives. `parsed` is analyzeResume()'s
 * output (with an AI reading folded in, if any) — its name, experience and
 * AI fields are used instead of reading the text twice.
 */
export function extractCandidateDetails(rawText, parsed = null, { now = new Date() } = {}) {
  const t = cleanText(rawText);
  const readable = (t.match(/[A-Za-z]/g) || []).length >= 80;
  const empty = Object.fromEntries(DETAIL_KEYS.map((k) => [k, '']));
  if (!readable) return { ...empty, education: [] };
  const name = splitName(parsed?.name || guessName(t));
  const addr = extractAddress(t);
  const years = parsed?.experience?.years;
  const details = {
    ...empty,
    ...name,
    father_name: extractFatherName(t),
    date_of_birth: extractDob(t, now),
    gender: extractGender(t),
    marital_status: extractMarital(t),
    alt_phone: (parsed?.contacts?.phones || [])[1] || '',
    ...addr,
    languages: extractLanguages(t),
    experience_years: years !== null && years !== undefined ? String(years) : '',
    ...extractCurrentJob(t),
    linkedin: parsed?.contacts?.linkedin || '',
    education: extractEducation(t, { now }),
  };
  return parsed?.ai ? mergeDetails(details, detailsFromAi(parsed.ai, now)) : details;
}

/** What the optional AI reading (sanitizeAiReading) gives, in candidate_details shape. */
export function detailsFromAi(ai, now = new Date()) {
  if (!ai) return { education: [] };
  const p = ai.personal || {};
  const name = p.first_name || p.last_name
    ? { first_name: titleCase(p.first_name), middle_name: titleCase(p.middle_name), last_name: titleCase(p.last_name) }
    : splitName(ai.name);
  return {
    ...name,
    father_name: p.father_name ? personName(p.father_name) : '',
    date_of_birth: p.date_of_birth ? parseResumeDate(p.date_of_birth, now) : '',
    gender: GENDERS.includes(p.gender) ? p.gender : '',
    address: tidy(p.address, 300),
    city: tidy(p.city, 60),
    state: tidy(p.state, 60),
    pincode: /^\d{6}$/.test(String(p.pincode || '')) ? String(p.pincode) : '',
    languages: tidy(p.languages, 120),
    experience_years: ai.total_experience_years !== null && ai.total_experience_years !== undefined ? String(ai.total_experience_years) : '',
    current_company: tidy(p.current_company, 120),
    current_designation: tidy(ai.current_title, 80),
    education: (p.education || []).map((e) => ({
      qualification: tidy(e.qualification, 80), institute: tidy(e.institute, 120), board: tidy(e.board, 80),
      year: /^(19|20)\d{2}$/.test(String(e.year || '')) ? String(e.year) : '', score: tidy(e.score, 30),
    })).filter((e) => e.qualification || e.institute).slice(0, MAX_EDUCATION),
  };
}

/**
 * `base` with its blanks filled from `fill` — what HR (or the rules) wrote
 * always wins. Education rows are taken from `fill` only when `base` has
 * none, so rows are never mixed from two readings.
 */
export function mergeDetails(base = {}, fill = {}) {
  const out = { ...base };
  for (const k of DETAIL_KEYS) {
    if (!tidy(out[k]) && tidy(fill?.[k])) out[k] = fill[k];
  }
  out.education = (base.education || []).length ? base.education : (fill?.education || []);
  return out;
}

/** Trimmed, known keys only, for saving on referrals.candidate_details. */
export function cleanDetails(d = {}) {
  const out = {};
  for (const k of DETAIL_KEYS) {
    const v = tidy(d[k], k === 'address' ? 300 : 150);
    if (v) out[k] = v;
  }
  const edu = (Array.isArray(d.education) ? d.education : [])
    .map((e) => Object.fromEntries(EDUCATION_KEYS.map((k) => [k, tidy(e?.[k], k === 'institute' ? 120 : 80)])))
    .filter((e) => e.qualification || e.institute)
    .slice(0, MAX_EDUCATION);
  if (edu.length) out.education = edu;
  return out;
}

/** Which of the essentials HR still has to fill before the candidate moves on. */
export function missingEssentials(d = {}, { email = '', phone = '' } = {}) {
  const miss = [];
  if (!tidy(d.first_name)) miss.push('First name');
  if (!tidy(d.last_name)) miss.push('Surname');
  if (!tidy(email) && !tidy(phone)) miss.push('Email or phone');
  if (!tidy(d.father_name)) miss.push("Father's name");
  if (!(d.education || []).some((e) => tidy(e.qualification))) miss.push('Education');
  return miss;
}

/**
 * The joining form's own keys (joining__clean_details) pre-filled from the
 * candidate, so the joiner checks them instead of typing them again.
 */
export function joiningPrefill(details = {}, { email = '', phone = '' } = {}) {
  const d = cleanDetails(details);
  const edu = (d.education || [])[0] || {};
  const map = {
    first_name: d.first_name, middle_name: d.middle_name, last_name: d.last_name, father_name: d.father_name,
    gender: d.gender, date_of_birth: d.date_of_birth, marital_status: d.marital_status,
    phone: String(phone || '').replace(/\D/g, '').slice(-10), alt_phone: d.alt_phone, personal_email: String(email || '').trim().toLowerCase(),
    permanent_address: d.address, city: d.city, state: d.state, pincode: d.pincode,
    qualification: edu.qualification, institute: edu.institute, passing_year: edu.year,
    prev_employer: d.current_company, prev_designation: d.current_designation, experience_years: d.experience_years,
    languages: d.languages,
  };
  return Object.fromEntries(Object.entries(map).filter(([, v]) => tidy(v)).map(([k, v]) => [k, tidy(v, k === 'permanent_address' ? 500 : 150)]));
}
