// HR Letters (20261207_1): Attendance Warning Letter and Performance
// Improvement Plan (PIP). Pure helpers shared by the HR page, the
// employee's My Letters page and the unit tests — no Supabase here.
//
// A template is HTML with {{field}} placeholders. HR edits it on the web
// (Templates tab); issuing fills it once per employee, and the filled HTML
// is what is stored, emailed and shown in the CrewCore app. Keep the markup
// to simple tags with inline styles: the same HTML is rendered by email
// clients, the browser's print-to-PDF and the app (expo-print + its own
// reader in D:\CrewCore\lib\letterHtml.ts).

// 14 Dec 2026 (Raniwala): the PIP letter goes to the employee only (their
// reporting manager in cc) and no longer carries the acknowledgement or the
// manager's review record; the review record is its own letter, the "PIP
// Review Record", sent to the reporting manager as the second phase of the
// PIP. The warning letter is now two letters (Raniwala's formats of 14 Dec
// 2026): the Verbal Warning Letter (first warning) and the Written Warning
// Letter (final warning). 'attendance_warning' is the single warning letter issued before
// that: it is kept so those letters still show and can be emailed again,
// but it is no longer offered for new letters (legacy).
export const LETTER_TYPES = {
  pip: {
    key: 'pip',
    label: 'Performance Improvement Plan (PIP)',
    short: 'PIP',
    subject: 'Performance Improvement Plan (PIP)',
    notifyTitle: 'Performance Improvement Plan',
    icon: 'fa-chart-line',
  },
  pip_review: {
    key: 'pip_review',
    label: 'PIP Review Record (to Reporting Manager)',
    short: 'PIP Review',
    subject: 'PIP Review Record',
    notifyTitle: 'PIP Review Record',
    icon: 'fa-clipboard-check',
    // Sent to the employee's reporting manager, about the employee.
    toManager: true,
  },
  warning_first: {
    key: 'warning_first',
    label: 'Verbal Warning Letter (First Warning)',
    short: 'Verbal Warning',
    subject: 'First Warning (Verbal) – Irregular Attendance',
    notifyTitle: 'Verbal Warning Letter',
    icon: 'fa-triangle-exclamation',
  },
  warning_final: {
    key: 'warning_final',
    label: 'Written Warning Letter (Final Warning)',
    short: 'Written Warning',
    subject: 'Written Warning – Irregular Attendance',
    notifyTitle: 'Written Warning Letter',
    icon: 'fa-circle-exclamation',
  },
  attendance_warning: {
    key: 'attendance_warning',
    label: 'Attendance Warning Letter',
    short: 'Attendance Warning',
    subject: 'Warning Letter – Irregular Attendance',
    notifyTitle: 'Attendance Warning Letter',
    icon: 'fa-user-clock',
    legacy: true,
  },
};
/** Every type, old ones included (filters, display). */
export const LETTER_TYPE_KEYS = Object.keys(LETTER_TYPES);
/** The types HR can issue and edit the format of. */
export const ISSUABLE_TYPE_KEYS = LETTER_TYPE_KEYS.filter((k) => !LETTER_TYPES[k].legacy);
/** The letter choices on the Issue tab, in two groups. */
export const LETTER_GROUPS = [
  { key: 'pip', label: 'Performance Improvement Plan', types: ['pip', 'pip_review'] },
  { key: 'warning', label: 'Warning Letters', types: ['warning_first', 'warning_final'] },
];

const WARNING_TYPES = new Set(['attendance_warning', 'warning_first', 'warning_final']);
/** An attendance warning letter (first, final or the old single one). */
export const isWarningType = (type) => WARNING_TYPES.has(type);
/** The letter that records the verbal warning, for the Written Warning's "given to you on". */
export const FIRST_WARNING_TYPES = ['warning_first'];

export const REVIEW_STAGES = ['Initial Review', 'Mid-Period Review', 'Final Review'];

/** The letter icon (Font Awesome class). */
export const letterIcon = (type) => LETTER_TYPES[type]?.icon || 'fa-envelope';

// Company letterheads. Raniwala's is the A4 page from their PIP format
// (public/letterheads/raniwala-a4.png), with the logo and the address block
// cut out of it for the on-screen sheet and the email.
export const LETTERHEADS = {
  raniwala: {
    key: 'raniwala',
    legalName: 'Raniwala Jewellers Pvt. Ltd.',
    a4: '/letterheads/raniwala-a4.png',
    logo: '/letterheads/raniwala-logo.png',
    footer: '/letterheads/raniwala-footer.png',
    color: '#b7687a',
  },
};

/** Letterhead key for a company, or null for a plain letter. */
export const letterheadFor = (tenant) => (/raniwala/i.test(tenant?.company_name || '') ? 'raniwala' : null);

/** Name printed in "For <company>" — the legal name when a letterhead has one. */
export const letterCompanyName = (tenant) => LETTERHEADS[letterheadFor(tenant)]?.legalName || tenant?.company_name || '';

// ── Fields ─────────────────────────────────────────────────────────────────
const COMMON_FIELDS = [
  { key: 'employee_name', label: 'Employee Name' },
  { key: 'employee_id', label: 'Employee ID' },
  { key: 'designation', label: 'Designation' },
  { key: 'department', label: 'Department' },
  { key: 'reporting_manager', label: "Reporting Manager" },
  { key: 'letter_date', label: 'Letter Date' },
  { key: 'company_name', label: 'Company Name' },
  { key: 'signatory_name', label: 'Signatory Name' },
  { key: 'signatory_designation', label: 'Signatory Designation' },
];
const PIP_FIELDS = [
  { key: 'pip_duration_days', label: 'PIP Duration (days)' },
  { key: 'pip_start', label: 'PIP Start Date' },
  { key: 'pip_end', label: 'PIP End Date' },
  { key: 'performance_concerns', label: 'Performance Concerns (list)' },
];
const ATTENDANCE_FIELDS = [
  { key: 'period_from', label: 'Period From' },
  { key: 'period_to', label: 'Period To' },
  { key: 'absent_days', label: 'Absent Days' },
  { key: 'late_days', label: 'Late Arrivals' },
  { key: 'mispunch_days', label: 'Mispunch Days' },
  { key: 'half_days', label: 'Half Days' },
  { key: 'attendance_details', label: 'Attendance Dates (list)' },
  { key: 'reply_by', label: 'Reply By Date' },
];
export const LETTER_FIELDS = {
  pip: [...COMMON_FIELDS, ...PIP_FIELDS],
  pip_review: [
    ...COMMON_FIELDS,
    ...PIP_FIELDS,
    { key: 'pip_letter_date', label: 'PIP Letter Date' },
    { key: 'review_stage', label: 'Review Stage' },
    { key: 'review_by', label: 'Return Review By' },
  ],
  warning_first: [...COMMON_FIELDS, ...ATTENDANCE_FIELDS, { key: 'verbal_warning_date', label: 'Verbal Warning Date' }],
  warning_final: [...COMMON_FIELDS, ...ATTENDANCE_FIELDS, { key: 'verbal_warning_date', label: 'Verbal Warning Date' }],
  attendance_warning: [...COMMON_FIELDS, ...ATTENDANCE_FIELDS],
};

// Fields that are already HTML (built here, escaped piece by piece).
const HTML_FIELDS = new Set(['performance_concerns', 'attendance_details']);
const BLANK = '__________';

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

/**
 * Fills a template. Known-but-empty fields print as a blank line (the letter
 * still reads like the paper form); an unknown {{x}} is left as it is so a
 * typo shows up in the preview instead of silently disappearing.
 */
export function renderLetter(templateHtml, fields) {
  return String(templateHtml || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key) => {
    if (!(key in (fields || {}))) return whole;
    const v = fields[key];
    if (v == null || String(v).trim() === '') return BLANK;
    return HTML_FIELDS.has(key) ? String(v) : esc(v);
  });
}

/**
 * The fields of a blank template (16 Dec 2026): every detail a line to fill
 * in by hand, the company's name printed, and a few empty lines for the
 * areas of improvement.
 */
export function blankLetterFields(type, { companyName = '' } = {}) {
  const fields = Object.fromEntries((LETTER_FIELDS[type] || []).map((f) => [f.key, '']));
  fields.company_name = companyName;
  if ('performance_concerns' in fields) fields.performance_concerns = `<ul>${'<li>____________________________________________________________</li>'.repeat(4)}</ul>`;
  if ('attendance_details' in fields) fields.attendance_details = '<p><strong>Dates:</strong> ____________________________________________________________</p>';
  return fields;
}

/** A company's format as a blank template, to print or fill in by hand. */
export const blankLetterHtml = (templateHtml, type, opts) => renderLetter(templateHtml, blankLetterFields(type, opts));

/** Placeholders a template uses that the letter type does not fill. */
export function unknownPlaceholders(templateHtml, type) {
  const known = new Set((LETTER_FIELDS[type] || []).map((f) => f.key));
  const found = [...String(templateHtml || '').matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]);
  return [...new Set(found.filter((k) => !known.has(k)))];
}

// ── Dates ──────────────────────────────────────────────────────────────────
/** 'YYYY-MM-DD' → 'DD/MM/YYYY' (the format's own date style). */
export function fmtLetterDate(ds) {
  if (!ds || !/^\d{4}-\d{2}-\d{2}/.test(ds)) return '';
  const [y, m, d] = ds.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

export function addDays(ds, n) {
  const [y, m, d] = ds.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Last day of a PIP that starts on `start` and runs `days` days (start counts). */
export const pipEndDate = (start, days) => (start && days > 0 ? addDays(start, Math.round(days) - 1) : '');

/** Whole days from `a` to `b` ('YYYY-MM-DD'). */
export function daysBetween(a, b) {
  const t = (ds) => { const [y, m, d] = ds.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400000);
}

/** 'DD/MM/YYYY' (how letters store their dates) → 'YYYY-MM-DD'; '' if not one. */
export function isoFromLetterDate(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s || '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

// ── Performance concerns ───────────────────────────────────────────────────
/** Text box → list of concerns (one per line, bullets/numbers stripped). */
export const concernLines = (text) => String(text || '')
  .split(/\r?\n/)
  .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
  .filter(Boolean);

export const concernsHtml = (text) => {
  const lines = concernLines(text);
  return lines.length ? `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '';
};

// ── Attendance ─────────────────────────────────────────────────────────────
const COUNTED = { Absent: 'absent', Late: 'late', Mispunch: 'mispunch', 'Half Day': 'halfDay' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (ds) => `${Number(ds.slice(8, 10))} ${MON[Number(ds.slice(5, 7)) - 1]}`;

/**
 * One employee's attendance rows in a period → counts and dates for the
 * warning letter. Counts the marked statuses only (Absent, Late, Mispunch,
 * Half Day); a day with no attendance row at all is not counted, so HR can
 * still correct the numbers before issuing.
 */
export function summarizeAttendance(rows, from, to) {
  const out = { absent: 0, late: 0, mispunch: 0, halfDay: 0, dates: { absent: [], late: [], mispunch: [], halfDay: [] } };
  const seen = new Set();
  for (const r of rows || []) {
    if (!r?.date || r.date < from || r.date > to) continue;
    const k = COUNTED[r.status];
    if (!k || seen.has(`${k}|${r.date}`)) continue;
    seen.add(`${k}|${r.date}`);
    out[k] += 1;
    out.dates[k].push(r.date);
  }
  for (const k of Object.keys(out.dates)) out.dates[k].sort();
  return out;
}

/** The "dates" list printed under the counts. */
export function attendanceDetailsHtml(summary) {
  if (!summary) return '';
  const parts = [
    ['Absent', summary.dates.absent],
    ['Late arrival', summary.dates.late],
    ['Mispunch', summary.dates.mispunch],
    ['Half day', summary.dates.halfDay],
  ].filter(([, list]) => list.length);
  if (!parts.length) return '';
  return `<ul>${parts.map(([label, list]) => `<li><strong>${label}:</strong> ${esc(list.map(dayLabel).join(', '))}</li>`).join('')}</ul>`;
}

// ── Per-employee fields ────────────────────────────────────────────────────
const fullName = (p) => [p?.first_name, p?.middle_name, p?.last_name].filter(Boolean).join(' ');

/**
 * Everything one employee's letter is filled with.
 * `common`: what HR set once for the batch (dates, signatory…);
 * `own`: this employee's own inputs (concerns, attendance counts).
 */
export function buildLetterFields({ type, emp, managerName = '', companyName = '', common = {}, own = {} }) {
  const fields = {
    employee_name: fullName(emp),
    employee_id: emp?.employee_id || emp?.essl_employee_code || '',
    designation: emp?.designation || '',
    department: emp?.department || '',
    reporting_manager: managerName || '',
    letter_date: fmtLetterDate(common.letter_date),
    company_name: companyName,
    signatory_name: common.signatory_name || '',
    signatory_designation: common.signatory_designation || '',
  };
  if (type === 'pip') {
    const days = Number(common.pip_duration_days) || 30;
    fields.pip_duration_days = String(days);
    fields.pip_start = fmtLetterDate(common.pip_start);
    fields.pip_end = fmtLetterDate(pipEndDate(common.pip_start, days));
    fields.performance_concerns = concernsHtml(own.concerns);
  } else if (type === 'pip_review') {
    // The PIP the review is for: own.pip = { start, end, letterDate } (ISO dates).
    const pip = own.pip || {};
    fields.pip_duration_days = pip.start && pip.end ? String(daysBetween(pip.start, pip.end) + 1) : '';
    fields.pip_start = fmtLetterDate(pip.start);
    fields.pip_end = fmtLetterDate(pip.end);
    fields.pip_letter_date = fmtLetterDate(pip.letterDate);
    fields.performance_concerns = concernsHtml(own.concerns);
    fields.review_stage = common.review_stage || '';
    fields.review_by = fmtLetterDate(common.review_by);
  } else {
    const n = (v) => (v === '' || v == null ? '0' : String(v));
    fields.period_from = fmtLetterDate(common.period_from);
    fields.period_to = fmtLetterDate(common.period_to);
    fields.absent_days = n(own.absent);
    fields.late_days = n(own.late);
    fields.mispunch_days = n(own.mispunch);
    fields.half_days = n(own.halfDay);
    fields.attendance_details = own.detailsHtml || '';
    fields.reply_by = fmtLetterDate(common.reply_by);
    if (type === 'warning_first' || type === 'warning_final') fields.verbal_warning_date = fmtLetterDate(own.verbalWarning);
  }
  return fields;
}

/** Checks before a batch is issued; returns a list of problems (empty = fine). */
export function validateBatch({ type, common, employees, own }) {
  const errs = [];
  if (!employees?.length) errs.push('Select at least one employee.');
  if (!common?.letter_date) errs.push('Set the letter date.');
  if (type === 'pip') {
    if (!common?.pip_start) errs.push('Set the PIP start date.');
    const d = Number(common?.pip_duration_days);
    if (!(d >= 1 && d <= 365)) errs.push('PIP duration must be 1 to 365 days.');
    const missing = (employees || []).filter((e) => concernLines(own?.[e.id]?.concerns).length === 0);
    if (missing.length) errs.push(`Add at least one performance concern for: ${missing.map(fullName).join(', ')}.`);
  } else if (type === 'pip_review') {
    if (!common?.review_stage) errs.push('Choose the review stage.');
    const noManager = (employees || []).filter((e) => !own?.[e.id]?.recipient);
    if (noManager.length) errs.push(`No reporting manager to send the review to for: ${noManager.map(fullName).join(', ')}. Set their reporting manager on the employee profile first.`);
  } else {
    if (!common?.period_from || !common?.period_to) errs.push('Set the attendance period.');
    else if (common.period_from > common.period_to) errs.push('The attendance period ends before it starts.');
    // Both of Raniwala's warning letters state the day the verbal warning was given.
    if (type === 'warning_first' || type === 'warning_final') {
      const missing = (employees || []).filter((e) => !own?.[e.id]?.verbalWarning);
      if (missing.length) errs.push(`Set the verbal warning date for: ${missing.map(fullName).join(', ')}.`);
    }
  }
  return errs;
}

// ── Email address ──────────────────────────────────────────────────────────
/** Phone-only logins get a made-up address that can't receive mail. */
export const isRealEmail = (email) => !!email && /@/.test(email) && !/@phone\.crewcore\.internal$/i.test(email);

// ── Printable page ─────────────────────────────────────────────────────────
const VOID_TAGS = new Set(['br', 'hr', 'img', 'meta', 'link', 'input', 'wbr']);
const INLINE_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'span', 'a', 'font', 'small', 'sub', 'sup']);

/**
 * Splits letter HTML into its top-level blocks ('<p>…</p>', '<ul>…</ul>',
 * loose text…) without a DOM, so it works in the browser, Node and the app.
 */
export function topLevelBlocks(html) {
  const src = String(html || '');
  const blocks = [];
  let depth = 0;
  let start = 0;
  const re = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g;
  let m;
  while ((m = re.exec(src))) {
    const tag = (m[1] || '').toLowerCase();
    if (!tag || INLINE_TAGS.has(tag)) continue; // comment, or <b>/<span>… inside running text
    const closing = m[0][1] === '/';
    const selfClosing = VOID_TAGS.has(tag) || /\/>$/.test(m[0]);
    if (closing) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) { blocks.push(src.slice(start, re.lastIndex)); start = re.lastIndex; }
    } else if (selfClosing) {
      if (depth === 0) {
        if (src.slice(start, m.index).trim()) blocks.push(src.slice(start, m.index));
        blocks.push(m[0]);
        start = re.lastIndex;
      }
    } else {
      if (depth === 0 && src.slice(start, m.index).trim()) { blocks.push(src.slice(start, m.index)); start = m.index; }
      else if (depth === 0) start = m.index;
      depth += 1;
    }
  }
  if (src.slice(start).trim()) blocks.push(src.slice(start));
  return blocks.map((b) => b.trim()).filter((b) => b && b !== '<br>' && b !== '<br/>');
}

/**
 * A whole HTML document for print / Save as PDF: A4 pages with the
 * letterhead on every page. The letterhead is a fixed, full-page image with
 * a transparent background laid over the page (browsers repeat fixed
 * elements on every printed page; a positioned table here would stop them
 * repeating the header/footer rows, and so would empty ones — hence the
 * &nbsp;); each block of the
 * letter is its own row of a table whose empty header and footer rows the
 * browser also repeats on every page, keeping the text below the logo and
 * above the address block. `assetBase` makes the image URL absolute for a
 * new window / the app.
 */
export function printableLetterHtml({ bodyHtml, letterhead, title = 'Letter', assetBase = '' }) {
  const lh = LETTERHEADS[letterhead];
  const [top, side, bottom] = lh ? [58, 22, 54] : [18, 18, 16];
  const rows = topLevelBlocks(bodyHtml).map((b) => `<tr><td>${b}</td></tr>`).join('\n');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
@page{size:A4;margin:0}
html,body{margin:0;padding:0;background:#fff}
body{font-family:Cambria,Georgia,'Times New Roman',serif;font-size:12.5px;line-height:1.5;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.lh-bg{position:fixed;left:0;top:0;width:210mm;height:297mm;pointer-events:none}
.lh-bg img{display:block;width:100%;height:100%}
table.lh-page{width:100%;border-collapse:collapse}
table.lh-page>thead>tr>td{height:${top}mm;padding:0}
table.lh-page>tfoot>tr>td{height:${bottom}mm;padding:0}
table.lh-page>tbody>tr>td{padding:0 ${side}mm}
.lh-page li,.lh-page table tr{break-inside:avoid}
.lh-page h1,.lh-page h2,.lh-page h3{margin:0 0 10px}
.lh-page p{margin:0 0 8px}
.lh-page ul,.lh-page ol{margin:0 0 8px;padding-left:22px}
.lh-page hr{border:0;border-top:1px dashed #bbb;margin:14px 0}
@media screen{body{width:210mm;margin:0 auto}}
</style></head><body>
${lh ? `<div class="lh-bg"><img src="${esc(assetBase + lh.a4)}" alt=""></div>` : ''}
<table class="lh-page"><thead><tr><td>&nbsp;</td></tr></thead><tfoot><tr><td>&nbsp;</td></tr></tfoot>
<tbody>
${rows}
</tbody></table>
</body></html>`;
}

// ── Sanitising HR's edits (browser only) ───────────────────────────────────
const ALLOWED_TAGS = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'LI',
  'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'HR', 'DIV', 'SPAN']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'SVG', 'MATH']);
const ALLOWED_ATTRS = new Set(['style', 'align', 'colspan', 'rowspan', 'border', 'cellpadding', 'cellspacing', 'width']);

/**
 * Keeps only plain formatting from the contentEditable editor (pasting from
 * Word brings a lot of junk): unknown tags are unwrapped, scripts and event
 * handlers dropped, and CSS that can load anything removed.
 */
export function sanitizeLetterHtml(html) {
  if (typeof DOMParser === 'undefined') return String(html || '');
  const doc = new DOMParser().parseFromString(`<div id="root">${html || ''}</div>`, 'text/html');
  const root = doc.getElementById('root');
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 8) { child.remove(); continue; } // comments
      if (child.nodeType !== 1) continue;
      const tag = child.tagName;
      if (DROP_TAGS.has(tag)) { child.remove(); continue; }
      walk(child);
      if (!ALLOWED_TAGS.has(tag)) {
        child.replaceWith(...child.childNodes);
        continue;
      }
      for (const attr of [...child.attributes]) {
        const name = attr.name.toLowerCase();
        if (!ALLOWED_ATTRS.has(name)) child.removeAttribute(attr.name);
        else if (name === 'style' && /url\s*\(|expression\s*\(|javascript:|@import/i.test(attr.value)) child.removeAttribute(attr.name);
      }
    }
  };
  walk(root);
  return root.innerHTML;
}

// ── Default templates ──────────────────────────────────────────────────────
const TBL = 'style="border-collapse:collapse;width:100%" border="1" cellpadding="6"';
const DETAILS = (rows) => `<table style="border-collapse:collapse" cellpadding="2">${rows
  .map(([label, key]) => `<tr><td style="padding-right:14px"><strong>${label}:</strong></td><td>${key}</td></tr>`).join('')}</table>`;

const EMPLOYEE_DETAILS = [
  ['Employee Name', '{{employee_name}}'],
  ['Employee ID', '{{employee_id}}'],
  ['Designation', '{{designation}}'],
  ['Department', '{{department}}'],
  ['Reporting Manager', '{{reporting_manager}}'],
];

const SIGNATORY = `<p style="margin-top:22px"><strong>For {{company_name}}</strong></p>
<p><br><br>Authorised Signatory<br>Name: {{signatory_name}}<br>Designation: {{signatory_designation}}<br>Date: {{letter_date}}</p>`;

// Raniwala's PIP format (PIP -Format.docx, 7 Dec 2026), word for word up to
// the signatory. Since 14 Dec 2026 the employee's letter stops there: no
// employee acknowledgement form (the employee acknowledges in the CrewCore
// app) and no review record — that is the separate PIP Review Record below,
// sent to the reporting manager.
const PIP_TEMPLATE = `<h2 style="text-align:center;text-decoration:underline">PERFORMANCE IMPROVEMENT PLAN (PIP)</h2>
<p style="text-align:right"><strong>Date:</strong> {{letter_date}}</p>
<p><strong><u>Employee Details</u></strong></p>
${DETAILS([...EMPLOYEE_DETAILS, ['PIP Duration', '{{pip_duration_days}} Days'], ['PIP Period', '{{pip_start}} to {{pip_end}}']])}
<p style="margin-top:12px"><strong>Subject: Performance Improvement Plan (PIP)</strong></p>
<p>Dear {{employee_name}},</p>
<p><strong>This letter serves as a formal notification that you are being placed on a {{pip_duration_days}}-day Performance Improvement Plan (PIP) effective from {{pip_start}} to {{pip_end}}.</strong></p>
<p>The purpose of this plan is to address the performance gaps identified in your current role and provide you with a structured opportunity to demonstrate the required improvement in your performance and deliverables.</p>
<p>Despite the guidance, support, feedback and opportunities provided, certain aspects of your performance have not consistently met the expectations of your role.</p>
<p><strong>1. Areas of Improvement Identified</strong></p>
<p>The following areas have been identified for improvement:</p>
<div>{{performance_concerns}}</div>
<p><strong>2. Expected Improvements and Action Plan</strong></p>
<p>During the PIP period, you are expected to demonstrate immediate and sustained improvement in the following areas:</p>
<ul>
<li><strong>Ownership and Accountability:</strong> Take responsibility for assigned tasks and ensure timely completion of deliverables.</li>
<li><strong>Quality of Work:</strong> Maintain accuracy, consistency and quality in all assigned responsibilities.</li>
<li><strong>Productivity and Timeliness:</strong> Complete tasks within agreed timelines and demonstrate effective work planning and prioritisation.</li>
<li><strong>Professional Conduct:</strong> Demonstrate commitment, discipline, initiative and a professional approach towards work.</li>
<li><strong>Feedback Implementation:</strong> Actively work on feedback and guidance provided by the Reporting Manager and demonstrate visible improvement.</li>
<li><strong>Role-Specific Expectations:</strong> Meet the performance standards and responsibilities associated with your designation.</li>
</ul>
<p><strong>3. Performance Review and Monitoring</strong></p>
<ul>
<li>Your performance will be monitored throughout the {{pip_duration_days}}-day PIP period by your Reporting Manager.</li>
<li>Regular review discussions will be conducted to evaluate progress against the identified improvement areas.</li>
<li>Feedback and necessary guidance will be provided during the review period.</li>
<li>Your progress and overall performance will be formally assessed at the end of the PIP period.</li>
</ul>
<p><strong>4. Outcome of the PIP</strong></p>
<p>Successful completion of the PIP will be based on demonstrating satisfactory, measurable and sustained improvement in the identified areas and meeting the expected performance standards of your role.</p>
<p>Please note that failure to demonstrate the required improvement during or by the end of the PIP period may result in further management action, up to and including termination of employment, in accordance with applicable company policies and terms of employment.</p>
<p>We encourage you to treat this plan as an opportunity to address the identified gaps, improve your performance and meet the expectations of your role.</p>
<p>Please acknowledge receipt of this Performance Improvement Plan in the CrewCore app (My Letters).</p>
${SIGNATORY}`;

// The second phase of a PIP (14 Dec 2026): the review record that used to be
// at the foot of the PIP letter, now sent on its own to the employee's
// reporting manager to fill in at each review and return to HR. The employee
// does not get it.
const PIP_REVIEW_TEMPLATE = `<h2 style="text-align:center;text-decoration:underline">PIP REVIEW RECORD</h2>
<p style="text-align:center"><strong>(To be completed by Reporting Manager / HR)</strong></p>
<p style="text-align:right"><strong>Date:</strong> {{letter_date}}</p>
<p><strong><u>Employee Details</u></strong></p>
${DETAILS([...EMPLOYEE_DETAILS, ['PIP Letter Dated', '{{pip_letter_date}}'], ['PIP Duration', '{{pip_duration_days}} Days'], ['PIP Period', '{{pip_start}} to {{pip_end}}']])}
<p style="margin-top:12px"><strong>Subject: PIP Review Record – {{review_stage}}</strong></p>
<p>Dear {{reporting_manager}},</p>
<p>{{employee_name}} has been placed on a {{pip_duration_days}}-day Performance Improvement Plan (PIP) from {{pip_start}} to {{pip_end}}, with you as the Reporting Manager monitoring the plan.</p>
<p>Please review {{employee_name}}'s progress against the areas of improvement below for the <strong>{{review_stage}}</strong>, record your remarks in the review record and return it to HR by <strong>{{review_by}}</strong>.</p>
<p><strong>Areas of Improvement Identified</strong></p>
<div>{{performance_concerns}}</div>
<p style="text-align:center;margin-top:18px"><strong><u>REVIEW RECORD</u></strong></p>
<table ${TBL}>
<tr><th>Review Stage</th><th>Review Date</th><th>Remarks / Progress</th></tr>
<tr><td>Initial Review</td><td>__________</td><td>__________</td></tr>
<tr><td>Mid-Period Review</td><td>__________</td><td>__________</td></tr>
<tr><td>Final Review</td><td>__________</td><td>__________</td></tr>
</table>
<p style="margin-top:12px"><strong>Final Assessment:</strong></p>
<p>[ ] Improvement Satisfactory – PIP Successfully Completed<br>[ ] Improvement Unsatisfactory – Further Management Action Required</p>
<p><strong>Reporting Manager's Remarks:</strong></p>
<p>______________________________________________________________</p>
<p><strong>Reporting Manager's Signature:</strong> __________________<br><strong>HR Representative:</strong> __________________<br><strong>Date:</strong> __________________</p>
${SIGNATORY}`;

const ATTENDANCE_TABLE = `<table ${TBL}>
<tr><th style="text-align:left">Particulars</th><th>Days</th></tr>
<tr><td>Absent without approved leave</td><td style="text-align:center">{{absent_days}}</td></tr>
<tr><td>Late arrivals</td><td style="text-align:center">{{late_days}}</td></tr>
<tr><td>Mispunch (missing punch)</td><td style="text-align:center">{{mispunch_days}}</td></tr>
<tr><td>Half days</td><td style="text-align:center">{{half_days}}</td></tr>
</table>
<div style="margin-top:8px">{{attendance_details}}</div>`;

const ADVISED = `<p><strong>You are hereby advised to:</strong></p>
<ul>
<li>Report to work on time as per your shift timings and mark your attendance correctly every day.</li>
<li>Apply for leave in advance and obtain approval from your Reporting Manager before availing it.</li>
<li>Inform your Reporting Manager / HR immediately in case of any emergency.</li>
<li>Regularise any missing punch within the time allowed by the company.</li>
</ul>`;

const ACKNOWLEDGEMENT = (what) => `<hr>
<p style="text-align:center"><strong><u>EMPLOYEE ACKNOWLEDGEMENT</u></strong></p>
<p>I acknowledge receipt of this ${what} and understand the attendance concerns and expectations communicated to me.</p>
<p><strong>Employee Name:</strong> {{employee_name}}<br><strong>Employee ID:</strong> {{employee_id}}<br><strong>Employee Signature:</strong> __________________________<br><strong>Date:</strong> __________________________</p>`;

// No Raniwala format was supplied for the warning letters (7 Dec 2026):
// written in the same style as their PIP letter. HR can change any of it on
// the Letter Formats tab.
const ATTENDANCE_TEMPLATE = `<h2 style="text-align:center;text-decoration:underline">ATTENDANCE WARNING LETTER</h2>
<p style="text-align:right"><strong>Date:</strong> {{letter_date}}</p>
<p><strong><u>Employee Details</u></strong></p>
${DETAILS(EMPLOYEE_DETAILS)}
<p style="margin-top:12px"><strong>Subject: Warning Letter for Irregular Attendance</strong></p>
<p>Dear {{employee_name}},</p>
<p><strong>This letter serves as a formal warning regarding your irregular attendance during the period from {{period_from}} to {{period_to}}.</strong></p>
<p>As per the attendance records of the company, the following irregularities have been observed against your name:</p>
${ATTENDANCE_TABLE}
<p>Regular and punctual attendance is an essential condition of your employment. Your attendance during the above period is not in line with the company's attendance policy and affects the working of your team and department.</p>
${ADVISED}
<p>Please note that any further instance of unauthorised absence, late arrival or attendance irregularity may lead to deduction of salary as per the company's policy and further disciplinary action, up to and including termination of employment, in accordance with applicable company policies and terms of employment.</p>
<p>You are requested to give your written explanation, if any, to HR by {{reply_by}}, and to treat this letter as an opportunity to improve your attendance.</p>
${SIGNATORY}
${ACKNOWLEDGEMENT('Attendance Warning Letter')}`;

const FIRST_WARNING_TEMPLATE = `<h2 style="text-align:center;text-decoration:underline">FIRST WARNING LETTER</h2>
<p style="text-align:right"><strong>Date:</strong> {{letter_date}}</p>
<p><strong><u>Employee Details</u></strong></p>
${DETAILS(EMPLOYEE_DETAILS)}
<p style="margin-top:12px"><strong>Subject: First Warning – Irregular Attendance</strong></p>
<p>Dear {{employee_name}},</p>
<p><strong>This letter serves as a first formal warning regarding your irregular attendance during the period from {{period_from}} to {{period_to}}.</strong> A verbal warning was given to you on {{verbal_warning_date}}, and this letter records it.</p>
<p>As per the attendance records of the company, the following irregularities have been observed against your name:</p>
${ATTENDANCE_TABLE}
<p>Regular and punctual attendance is an essential condition of your employment. Your attendance during the above period is not in line with the company's attendance policy and affects the working of your team and department.</p>
${ADVISED}
<p>Please note that if your attendance does not improve, a Final Warning Letter will be issued, and any further instance of unauthorised absence, late arrival or attendance irregularity may lead to deduction of salary as per the company's policy and further disciplinary action, up to and including termination of employment, in accordance with applicable company policies and terms of employment.</p>
<p>You are requested to give your written explanation, if any, to HR by {{reply_by}}, and to treat this letter as an opportunity to improve your attendance.</p>
${SIGNATORY}
${ACKNOWLEDGEMENT('First Warning Letter')}`;

const FINAL_WARNING_TEMPLATE = `<h2 style="text-align:center;text-decoration:underline">FINAL WARNING LETTER</h2>
<p style="text-align:right"><strong>Date:</strong> {{letter_date}}</p>
<p><strong><u>Employee Details</u></strong></p>
${DETAILS(EMPLOYEE_DETAILS)}
<p style="margin-top:12px"><strong>Subject: Final Warning – Irregular Attendance</strong></p>
<p>Dear {{employee_name}},</p>
<p>You were given a verbal warning on {{verbal_warning_date}} regarding your irregular attendance and were advised to improve it.</p>
<p><strong>Despite that warning, your attendance has not improved. This letter serves as a FINAL WARNING regarding your irregular attendance during the period from {{period_from}} to {{period_to}}.</strong></p>
<p>As per the attendance records of the company, the following irregularities have been observed against your name:</p>
${ATTENDANCE_TABLE}
<p>Your continued irregular attendance is a serious breach of the company's attendance policy and of the terms of your employment.</p>
${ADVISED}
<p><strong>Please note that this is your final warning. Any further instance of unauthorised absence, late arrival or attendance irregularity will lead to strict disciplinary action, which may include termination of your employment without any further warning, in accordance with applicable company policies and terms of employment.</strong></p>
<p>You are requested to give your written explanation, if any, to HR by {{reply_by}}.</p>
${SIGNATORY}
${ACKNOWLEDGEMENT('Final Warning Letter')}`;

// ── Raniwala's warning formats (14 Dec 2026), word for word ───────────────
// "Attendance Verbal Warning - Format.docx" (first warning) and "Attendance
// Written Warning - Format.docx" (final warning). They carry Raniwala's own
// late-arrival policy, so they are Raniwala's defaults only; other companies
// keep the general formats above. Table headings are shaded as in the Word
// files.
const SHADE = 'style="background:#f8ecd9"';
const RJ_DETAILS = `<table ${TBL}>
${EMPLOYEE_DETAILS.map(([label, key]) => `<tr><td ${SHADE}><strong>${label}</strong></td><td><strong>${key}</strong></td></tr>`).join('\n')}
</table>`;
const RJ_ATTENDANCE_TABLE = `<table ${TBL}>
<tr><th ${SHADE}>Particulars</th><th ${SHADE}>Days</th></tr>
<tr><td><strong>Absent without approved leave</strong></td><td style="text-align:center"><strong>{{absent_days}}</strong></td></tr>
<tr><td><strong>Late arrivals</strong></td><td style="text-align:center"><strong>{{late_days}}</strong></td></tr>
<tr><td><strong>Mispunch (missing punch)</strong></td><td style="text-align:center"><strong>{{mispunch_days}}</strong></td></tr>
<tr><td><strong>Half days</strong></td><td style="text-align:center"><strong>{{half_days}}</strong></td></tr>
</table>
<div style="margin-top:8px">{{attendance_details}}</div>`;
const RJ_LATE_POLICY = `<p><strong>Late Arrival / Early Departure Policy</strong></p>
<p>A 5-minute grace period for late arrival / early departure is allowed up to 3 times a month, which will be waived off. Beyond 3 instances, deductions apply as follows:</p>
<table ${TBL}>
<tr><th ${SHADE}>Late instances in a month</th><th ${SHADE}>Deduction</th></tr>
<tr><td><strong>Up to 3 (within the 5-minute grace period)</strong></td><td><strong>Waived off</strong></td></tr>
<tr><td><strong>4 to 6</strong></td><td><strong>0.5 day</strong></td></tr>
<tr><td><strong>7 to 9</strong></td><td><strong>1 day</strong></td></tr>
<tr><td><strong>Beyond 9</strong></td><td><strong>Every additional late is marked as a half day and deducted accordingly</strong></td></tr>
</table>
<p style="margin-top:8px">Repeated occurrences may also lead to warning letters and disciplinary action, as per company policy.</p>`;
const RJ_ATTENDANCE_NOTE = `<p>Regular and punctual attendance is an essential condition of your employment. Your attendance during the above period is not in line with the company's attendance policy and affects the working of your team and department.</p>`;
const RJ_REPLY = `<p>You are requested to give your written explanation, if any, to HR by {{reply_by}}, and to treat this letter as an opportunity to improve your attendance.</p>`;
const RJ_HEAD = (title, subject) => `<h2 style="text-align:center">${title}</h2>
<p style="text-align:right"><strong>Date:</strong> {{letter_date}}</p>
<p><strong>Employee Details</strong></p>
${RJ_DETAILS}
<p style="margin-top:12px"><strong>Subject: ${subject}</strong></p>
<p>Dear {{employee_name}},</p>`;

const RANIWALA_VERBAL_WARNING_TEMPLATE = `${RJ_HEAD('VERBAL WARNING LETTER (FIRST WARNING)', 'First Warning (Verbal) for Irregular Attendance')}
<p>This is your first warning regarding your irregular attendance during the period from {{period_from}} to {{period_to}}. A verbal warning was given to you on {{verbal_warning_date}}, as your late arrivals exceeded 3 in a month, and this letter records it.</p>
<p>As per the attendance records of the company, the following irregularities have been observed against your name:</p>
${RJ_ATTENDANCE_TABLE}
${RJ_ATTENDANCE_NOTE}
${RJ_LATE_POLICY}
${ADVISED}
<p>Please note that in future, deductions may apply as per company policy for late arrival or attendance irregularity. Repeated occurrences may also lead to a written warning and disciplinary action.</p>
${RJ_REPLY}
${SIGNATORY}
${ACKNOWLEDGEMENT('Verbal Warning Letter')}`;

const RANIWALA_WRITTEN_WARNING_TEMPLATE = `${RJ_HEAD('ATTENDANCE WARNING LETTER', 'Warning Letter for Irregular Attendance')}
<p>This letter serves as a formal warning regarding your irregular attendance during the period from {{period_from}} to {{period_to}}. Your late arrivals have exceeded 3 in a month. A verbal warning on this matter was given to you on {{verbal_warning_date}}.</p>
<p>As per the attendance records of the company, the following irregularities have been observed against your name:</p>
${RJ_ATTENDANCE_TABLE}
${RJ_ATTENDANCE_NOTE}
${RJ_LATE_POLICY}
${ADVISED}
<p>Please note that any further instance of unauthorised absence, late arrival or attendance irregularity may lead to deduction of salary as per the company's policy and further disciplinary action, up to and including termination of employment, in accordance with applicable company policies and terms of employment.</p>
${RJ_REPLY}
${SIGNATORY}
${ACKNOWLEDGEMENT('Attendance Warning Letter')}`;

/** A company's own built-in formats, by letterhead (over DEFAULT_TEMPLATES). */
export const COMPANY_TEMPLATES = {
  raniwala: {
    warning_first: RANIWALA_VERBAL_WARNING_TEMPLATE,
    warning_final: RANIWALA_WRITTEN_WARNING_TEMPLATE,
  },
};

/** The built-in format of a letter type for a company (its letterhead key). */
export const defaultTemplateFor = (type, letterhead) => COMPANY_TEMPLATES[letterhead]?.[type] || DEFAULT_TEMPLATES[type];

export const DEFAULT_TEMPLATES = {
  pip: PIP_TEMPLATE,
  pip_review: PIP_REVIEW_TEMPLATE,
  warning_first: FIRST_WARNING_TEMPLATE,
  warning_final: FINAL_WARNING_TEMPLATE,
  attendance_warning: ATTENDANCE_TEMPLATE,
};

/**
 * A PIP format saved before 14 Dec 2026 still carries the employee
 * acknowledgement and the manager's review record, which now go elsewhere.
 */
export const pipFormatHasOldParts = (html) => /EMPLOYEE\s+ACKNOWLEDGEMENT|REVIEW\s+RECORD/i.test(String(html || ''));

/** Email subject: "<letter subject> – <company>". */
export const letterSubject = (type, companyName) =>
  [LETTER_TYPES[type]?.subject || 'Letter', companyName].filter(Boolean).join(' – ');
