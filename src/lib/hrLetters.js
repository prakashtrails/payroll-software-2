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

export const LETTER_TYPES = {
  pip: {
    key: 'pip',
    label: 'Performance Improvement Plan (PIP)',
    short: 'PIP',
    subject: 'Performance Improvement Plan (PIP)',
    notifyTitle: 'Performance Improvement Plan',
  },
  attendance_warning: {
    key: 'attendance_warning',
    label: 'Attendance Warning Letter',
    short: 'Attendance Warning',
    subject: 'Warning Letter – Irregular Attendance',
    notifyTitle: 'Attendance Warning Letter',
  },
};
export const LETTER_TYPE_KEYS = Object.keys(LETTER_TYPES);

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
export const LETTER_FIELDS = {
  pip: [
    ...COMMON_FIELDS,
    { key: 'pip_duration_days', label: 'PIP Duration (days)' },
    { key: 'pip_start', label: 'PIP Start Date' },
    { key: 'pip_end', label: 'PIP End Date' },
    { key: 'performance_concerns', label: 'Performance Concerns (list)' },
  ],
  attendance_warning: [
    ...COMMON_FIELDS,
    { key: 'period_from', label: 'Period From' },
    { key: 'period_to', label: 'Period To' },
    { key: 'absent_days', label: 'Absent Days' },
    { key: 'late_days', label: 'Late Arrivals' },
    { key: 'mispunch_days', label: 'Mispunch Days' },
    { key: 'half_days', label: 'Half Days' },
    { key: 'attendance_details', label: 'Attendance Dates (list)' },
    { key: 'reply_by', label: 'Reply By Date' },
  ],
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
  } else {
    if (!common?.period_from || !common?.period_to) errs.push('Set the attendance period.');
    else if (common.period_from > common.period_to) errs.push('The attendance period ends before it starts.');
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

// Raniwala's PIP format (PIP -Format.docx, 7 Dec 2026), word for word.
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
<p>Please sign below as acknowledgement of receipt and understanding of this Performance Improvement Plan.</p>
${SIGNATORY}
<hr>
<p style="text-align:center"><strong><u>EMPLOYEE ACKNOWLEDGEMENT</u></strong></p>
<p>I acknowledge receipt of this Performance Improvement Plan and understand the performance concerns, expectations and improvement requirements communicated to me. My signature confirms receipt and acknowledgement of the plan.</p>
<p><strong>Employee Name:</strong> {{employee_name}}<br><strong>Employee ID:</strong> {{employee_id}}<br><strong>Employee Signature:</strong> __________________________<br><strong>Date:</strong> __________________________</p>
<p style="text-align:center;margin-top:18px"><strong><u>REVIEW RECORD (To be completed by Reporting Manager / HR)</u></strong></p>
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
<p><strong>Reporting Manager's Signature:</strong> __________________<br><strong>HR Representative:</strong> __________________<br><strong>Date:</strong> __________________</p>`;

// No Raniwala format was supplied for this one (7 Dec 2026): written in the
// same style as their PIP letter. HR can change any of it on the Templates tab.
const ATTENDANCE_TEMPLATE = `<h2 style="text-align:center;text-decoration:underline">ATTENDANCE WARNING LETTER</h2>
<p style="text-align:right"><strong>Date:</strong> {{letter_date}}</p>
<p><strong><u>Employee Details</u></strong></p>
${DETAILS(EMPLOYEE_DETAILS)}
<p style="margin-top:12px"><strong>Subject: Warning Letter for Irregular Attendance</strong></p>
<p>Dear {{employee_name}},</p>
<p><strong>This letter serves as a formal warning regarding your irregular attendance during the period from {{period_from}} to {{period_to}}.</strong></p>
<p>As per the attendance records of the company, the following irregularities have been observed against your name:</p>
<table ${TBL}>
<tr><th style="text-align:left">Particulars</th><th>Days</th></tr>
<tr><td>Absent without approved leave</td><td style="text-align:center">{{absent_days}}</td></tr>
<tr><td>Late arrivals</td><td style="text-align:center">{{late_days}}</td></tr>
<tr><td>Mispunch (missing punch)</td><td style="text-align:center">{{mispunch_days}}</td></tr>
<tr><td>Half days</td><td style="text-align:center">{{half_days}}</td></tr>
</table>
<div style="margin-top:8px">{{attendance_details}}</div>
<p>Regular and punctual attendance is an essential condition of your employment. Your attendance during the above period is not in line with the company's attendance policy and affects the working of your team and department.</p>
<p><strong>You are hereby advised to:</strong></p>
<ul>
<li>Report to work on time as per your shift timings and mark your attendance correctly every day.</li>
<li>Apply for leave in advance and obtain approval from your Reporting Manager before availing it.</li>
<li>Inform your Reporting Manager / HR immediately in case of any emergency.</li>
<li>Regularise any missing punch within the time allowed by the company.</li>
</ul>
<p>Please note that any further instance of unauthorised absence, late arrival or attendance irregularity may lead to deduction of salary as per the company's policy and further disciplinary action, up to and including termination of employment, in accordance with applicable company policies and terms of employment.</p>
<p>You are requested to give your written explanation, if any, to HR by {{reply_by}}, and to treat this letter as an opportunity to improve your attendance.</p>
${SIGNATORY}
<hr>
<p style="text-align:center"><strong><u>EMPLOYEE ACKNOWLEDGEMENT</u></strong></p>
<p>I acknowledge receipt of this Attendance Warning Letter and understand the attendance concerns and expectations communicated to me.</p>
<p><strong>Employee Name:</strong> {{employee_name}}<br><strong>Employee ID:</strong> {{employee_id}}<br><strong>Employee Signature:</strong> __________________________<br><strong>Date:</strong> __________________________</p>`;

export const DEFAULT_TEMPLATES = {
  pip: PIP_TEMPLATE,
  attendance_warning: ATTENDANCE_TEMPLATE,
};

/** Email subject: "<letter subject> – <company>". */
export const letterSubject = (type, companyName) =>
  [LETTER_TYPES[type]?.subject || 'Letter', companyName].filter(Boolean).join(' – ');
