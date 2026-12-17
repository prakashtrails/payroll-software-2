// HR Letters: HR uploads its own letter format as a Word file (.docx) and
// it becomes the editable letter format (Letter Formats tab). The Word
// document is turned into the same simple HTML the built-in formats use
// (paragraphs, bold/italic/underline, centring, lists, numbering, tables),
// and the blanks in it become employee fields, so issuing the letter fills
// it in for every selected employee:
//
//   Employee Name: ________        → Employee Name: {{employee_name}}
//   | Designation | (empty cell) | → | Designation | {{designation}} |
//   [Employee Name] / <<Emp Code>> / «Department» / Word MERGEFIELDs
//   Dear ______,                   → Dear {{employee_name}},
//   … effective from ____ to ____  → … from {{pip_start}} to {{pip_end}}
//   a blank list under "Areas of Improvement" → the concerns HR types
//
// Which "Name", "Designation" or "Date" a blank means depends on where it
// is: in the signature block it is the signatory's, in the employee's
// acknowledgement the employee fills date and signature by hand, and the
// review record is left for the manager. HR checks the result before saving.
//
// Pure apart from JSZip: no DOM, so it runs in the browser and the unit tests.
import JSZip from 'jszip';
import { LETTER_FIELDS, esc } from './hrLetters.js';

// The PIP letter and the PIP Review Record share the PIP's dates.
const isPipType = (type) => type === 'pip' || type === 'pip_review';

// ── A small XML reader (Word's XML is machine-written and well formed) ──────
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()];
  const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(code) ? String.fromCodePoint(code) : m;
});

export function parseXml(xml) {
  const root = { n: '#root', a: {}, c: [] };
  const stack = [root];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(String(xml || '')))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.c.push({ t: m[1] });
    else if (m[3]) {
      if (m[2] === '/') {
        for (let i = stack.length - 1; i > 0; i--) if (stack[i].n === m[3]) { stack.length = i; break; }
      } else {
        const a = {};
        m[4].replace(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_, k, v1, v2) => { a[k] = decode(v1 ?? v2 ?? ''); return ''; });
        const node = { n: m[3], a, c: [] };
        top.c.push(node);
        if (!m[5]) stack.push(node);
      }
    } else if (m[6] !== undefined) top.c.push({ t: decode(m[6]) });
  }
  return root;
}

const kids = (node, name) => (node?.c || []).filter((c) => c.n === name);
const kid = (node, name) => (node?.c || []).find((c) => c.n === name);
const textIn = (node) => (node?.c || []).map((c) => (c.t !== undefined ? c.t : textIn(c))).join('');
const val = (node) => node?.a?.['w:val'];
/** <w:b/>, <w:b w:val="true"/> = on; w:val 0/false/off/none = off. */
const isOn = (node) => !!node && !/^(0|false|off|none)$/i.test(val(node) ?? '1');

// ── Numbering (numbering.xml) ────────────────────────────────────────────────
function readNumbering(xml) {
  const byNum = new Map();
  if (!xml) return byNum;
  const root = parseXml(xml);
  const numbering = kid(root, 'w:numbering') || root;
  const abstract = new Map();
  for (const an of kids(numbering, 'w:abstractNum')) {
    const levels = {};
    for (const l of kids(an, 'w:lvl')) {
      levels[l.a['w:ilvl']] = {
        fmt: val(kid(l, 'w:numFmt')) || 'decimal',
        text: val(kid(l, 'w:lvlText')) ?? '%1.',
        start: Number(val(kid(l, 'w:start')) ?? 1) || 1,
      };
    }
    abstract.set(an.a['w:abstractNumId'], levels);
  }
  for (const num of kids(numbering, 'w:num')) {
    const levels = { ...(abstract.get(val(kid(num, 'w:abstractNumId'))) || {}) };
    for (const o of kids(num, 'w:lvlOverride')) {
      const s = kid(o, 'w:startOverride');
      const lv = o.a['w:ilvl'];
      if (s && levels[lv]) levels[lv] = { ...levels[lv], start: Number(val(s)) || 1 };
    }
    byNum.set(num.a['w:numId'], levels);
  }
  return byNum;
}

const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
const roman = (n) => ROMAN.reduce((s, [v, r]) => { while (n >= v) { s += r; n -= v; } return s; }, '');
const letters = (n) => { let s = ''; while (n > 0) { n -= 1; s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26); } return s; };
function numberText(fmt, n) {
  switch (fmt) {
    case 'lowerLetter': return letters(n);
    case 'upperLetter': return letters(n).toUpperCase();
    case 'lowerRoman': return roman(n);
    case 'upperRoman': return roman(n).toUpperCase();
    default: return String(n);
  }
}

// ── Word body → blocks ───────────────────────────────────────────────────────
// Paragraph: { kind:'p', tag, align, list:null|{ level }, segs:[{ t, b, i, u } | { br:true }] }
// Table:     { kind:'table', bordered, rows:[[{ colspan, blocks:[Paragraph|Table] }]] }
// Raw:       { kind:'raw', html }

const sameFmt = (a, b) => !!a.b === !!b.b && !!a.i === !!b.i && !!a.u === !!b.u;

function convertBody(body, numbering, stats) {
  const counters = new Map(); // numId → counts per level
  const field = { cur: null };   // Word complex field being read (MERGEFIELD …)

  const paragraph = (p) => {
    const pPr = kid(p, 'w:pPr');
    const style = val(kid(pPr, 'w:pStyle')) || '';
    const jc = val(kid(pPr, 'w:jc'));
    const align = jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : jc === 'both' || jc === 'distribute' ? 'justify' : '';
    const tag = /^(title|heading1)$/i.test(style) ? 'h2' : /^heading2$/i.test(style) ? 'h3' : 'p';
    const segs = [];
    const push = (t, f) => {
      if (!t) return;
      const last = segs[segs.length - 1];
      if (last && !last.br && sameFmt(last, f)) last.t += t;
      else segs.push({ t, b: !!f.b, i: !!f.i, u: !!f.u });
    };
    const mergeField = (instr) => {
      const name = /MERGEFIELD\s+"?([^"\\\s]+)"?/i.exec(instr || '')?.[1];
      return name ? `«${name.replace(/_/g, ' ')}»` : null;
    };

    const run = (r) => {
      const rPr = kid(r, 'w:rPr');
      if (isOn(kid(rPr, 'w:vanish'))) return;
      const f = { b: isOn(kid(rPr, 'w:b')), i: isOn(kid(rPr, 'w:i')), u: isOn(kid(rPr, 'w:u')) };
      for (const c of r.c) {
        if (c.t !== undefined) continue;
        switch (c.n) {
          case 'w:fldChar': {
            const type = c.a['w:fldCharType'];
            if (type === 'begin') field.cur = { instr: '', showing: false, merge: null };
            else if (type === 'separate' && field.cur) {
              field.cur.merge = mergeField(field.cur.instr);
              if (field.cur.merge) push(field.cur.merge, f);
              field.cur.showing = !field.cur.merge;
            } else if (type === 'end') {
              if (field.cur && !field.cur.showing && !field.cur.merge) {
                const merge = mergeField(field.cur.instr);
                if (merge) push(merge, f);
              }
              field.cur = null;
            }
            break;
          }
          case 'w:instrText':
            if (field.cur) field.cur.instr += textIn(c);
            break;
          case 'w:t':
            if (!field.cur || field.cur.showing) push(textIn(c), f);
            break;
          case 'w:tab': if (!field.cur || field.cur.showing) push('\u00a0\u00a0\u00a0\u00a0', f); break;
          case 'w:br': case 'w:cr':
            if (c.a['w:type'] !== 'page' && (!field.cur || field.cur.showing)) segs.push({ br: true });
            break;
          case 'w:noBreakHyphen': push('-', f); break;
          case 'w:drawing': case 'w:pict': case 'w:object': stats.pictures += 1; break;
          default: break;
        }
      }
    };

    const walk = (node) => {
      for (const c of node.c) {
        if (c.t !== undefined) continue;
        switch (c.n) {
          case 'w:r': run(c); break;
          case 'w:fldSimple': {
            const merge = mergeField(c.a['w:instr']);
            if (merge) push(merge, {});
            else walk(c);
            break;
          }
          case 'w:hyperlink': case 'w:smartTag': case 'w:ins': case 'w:customXml': case 'w:moveTo': case 'w:dir': case 'w:bdo':
            walk(c); break;
          case 'w:sdt': walk(kid(c, 'w:sdtContent') || { c: [] }); break;
          default: break; // w:pPr, w:del, w:proofErr, bookmarks…
        }
      }
    };
    walk(p);
    while (segs.length && segs[segs.length - 1].br) segs.pop();

    let list = null;
    let indent = 0;
    const numPr = kid(pPr, 'w:numPr');
    const numId = val(kid(numPr, 'w:numId'));
    if (numId && numId !== '0') {
      const level = Number(val(kid(numPr, 'w:ilvl')) || 0);
      indent = level;
      const levels = numbering.get(numId) || {};
      const lv = levels[level] || { fmt: 'bullet', text: '' };
      if (lv.fmt === 'bullet') list = { level };
      else if (lv.fmt !== 'none') {
        const counts = counters.get(numId) || [];
        counts[level] = (counts[level] ?? ((levels[level]?.start ?? 1) - 1)) + 1;
        counts.length = level + 1;
        counters.set(numId, counts);
        const label = String(lv.text || `%${level + 1}.`).replace(/%(\d)/g, (_, d) => {
          const k = Number(d) - 1;
          return numberText(levels[k]?.fmt || 'decimal', counts[k] ?? levels[k]?.start ?? 1);
        });
        const first = segs[0];
        if (label && first && !first.br && !first.i && !first.u) first.t = `${label} ${first.t}`;
        else if (label) segs.unshift({ t: `${label} `, b: !!(first && !first.br && first.b), i: false, u: false });
      }
    }
    return { kind: 'p', tag, align, list, segs, indent: list ? 0 : indent };
  };

  const table = (tbl) => {
    const tblPr = kid(tbl, 'w:tblPr');
    const borders = kid(tblPr, 'w:tblBorders');
    const bordered = /grid|table\s*grid/i.test(val(kid(tblPr, 'w:tblStyle')) || '')
      || !!borders?.c?.some((b) => b.n && !/^(nil|none)$/i.test(val(b) || 'nil'));
    const rows = [];
    for (const tr of kids(tbl, 'w:tr')) {
      const cells = [];
      for (const tc of kids(tr, 'w:tc')) {
        const tcPr = kid(tc, 'w:tcPr');
        const vMerge = kid(tcPr, 'w:vMerge');
        cells.push({
          colspan: Number(val(kid(tcPr, 'w:gridSpan')) || 1),
          merged: !!vMerge && (val(vMerge) || 'continue') !== 'restart',
          blocks: blocks(tc),
        });
      }
      if (cells.length) rows.push(cells);
    }
    return { kind: 'table', bordered, rows };
  };

  const blocks = (container) => {
    const out = [];
    for (const c of container.c) {
      if (c.n === 'w:p') out.push(paragraph(c));
      else if (c.n === 'w:tbl') out.push(table(c));
      else if (c.n === 'w:sdt') out.push(...blocks(kid(c, 'w:sdtContent') || { c: [] }));
      else if (c.n === 'w:customXml') out.push(...blocks(c));
    }
    return out;
  };

  return blocks(body);
}

// ── Text of a paragraph, split into lines at line breaks ─────────────────────
const segText = (segs) => segs.map((s) => s.t).join('');
const paraText = (p) => (p.kind === 'p' ? p.segs.map((s) => (s.br ? '\n' : s.t)).join('') : '');
const blockText = (b) => (b.kind === 'p' ? paraText(b) : b.kind === 'table' ? b.rows.map((r) => r.map((c) => c.blocks.map(blockText).join('\n')).join('\t')).join('\n') : '');

function splitLines(segs) {
  const lines = [[]];
  for (const s of segs) {
    if (s.br) lines.push([]);
    else lines[lines.length - 1].push(s);
  }
  return lines;
}
function joinLines(lines) {
  const out = [];
  lines.forEach((l, i) => { if (i) out.push({ br: true }); out.push(...l); });
  return out;
}

/** Replaces [from, to) of a line's text, keeping the formatting around it. */
function spliceLine(line, from, to, text) {
  const chars = [];
  for (const s of line) for (let k = 0; k < s.t.length; k++) chars.push({ ch: s.t[k], f: s });
  const near = chars[from]?.f || chars[from - 1]?.f || {};
  const f = { b: !!near.b && from < to, i: !!near.i && from < to, u: false };
  chars.splice(from, to - from, ...[...text].map((ch) => ({ ch, f })));
  const out = [];
  for (const c of chars) {
    const last = out[out.length - 1];
    if (last && sameFmt(last, c.f)) last.t += c.ch;
    else out.push({ t: c.ch, b: !!c.f.b, i: !!c.f.i, u: !!c.f.u });
  }
  return out;
}

// ── Which field a label means ────────────────────────────────────────────────
const SYNONYMS = {
  employee_name: ['employee name', 'name of employee', 'name of the employee', 'employee full name', 'emp name', 'staff name', 'employee', 'name'],
  employee_id: ['employee id', 'employee code', 'employee no', 'employee number', 'emp code', 'emp id', 'emp no', 'staff id', 'staff code', 'id', 'code'],
  designation: ['designation', 'position', 'job title', 'post'],
  department: ['department', 'dept', 'team', 'division'],
  reporting_manager: ['reporting manager', 'reporting to', 'reports to', 'reporting authority', 'reporting head', 'line manager', 'supervisor', 'manager'],
  letter_date: ['letter date', 'date of issue', 'issue date', 'date'],
  company_name: ['company name', 'company', 'organisation', 'organization'],
  signatory_name: ['signatory name', 'authorised signatory name', 'authorized signatory name'],
  signatory_designation: ['signatory designation'],
  pip_duration_days: ['pip duration', 'duration of pip', 'duration of the pip', 'duration'],
  pip_start: ['pip start date', 'pip start', 'start date', 'effective from', 'effective date', 'commencement date'],
  pip_end: ['pip end date', 'pip end', 'end date', 'completion date'],
  PERIOD: ['pip period', 'review period', 'period'],
  period_from: ['period from', 'from date', 'from'],
  period_to: ['period to', 'to date'],
  reply_by: ['reply by', 'reply by date', 'explanation by', 'respond by'],
  absent_days: ['absent days', 'days absent', 'number of absent days', 'no of absent days', 'absent'],
  late_days: ['late arrivals', 'late arrival', 'late days', 'late comings', 'late coming', 'late'],
  mispunch_days: ['mispunch days', 'mispunches', 'mispunch', 'miss punch', 'missed punches'],
  half_days: ['half days', 'half day'],
  performance_concerns: ['performance concerns', 'areas of improvement', 'concerns'],
  attendance_details: ['attendance details', 'attendance dates'],
};
const SYN_TO_KEY = new Map();
for (const [key, list] of Object.entries(SYNONYMS)) for (const s of list) if (!SYN_TO_KEY.has(s)) SYN_TO_KEY.set(s, key);
const ALL_SYNS = [...SYN_TO_KEY.keys()].sort((a, b) => b.length - a.length);
const synRe = (s) => s.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join("[\\s.'’]+");
const SYN_ALT = ALL_SYNS.map(synRe).join('|');

const normLabel = (s) => String(s || '').toLowerCase().replace(/[’']s\b/g, '').replace(/[_.]/g, ' ').replace(/\([^)]*\)/g, ' ')
  .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** A blank to fill: underscores, dots, dashes, empty brackets. */
const BLANK = '(?:_{2,}|\\.{4,}|…{2,}|-{4,}|\\[\\s*\\]|\\(\\s{2,}\\))';
const BLANK_ONLY = new RegExp(`^[\\s\\u00a0:：]*(?:${BLANK}[\\s\\u00a0]*)*$`);

const LABEL_BEFORE = "(?<=^[\\s\\u00a0]*(?:\\d+[.)][\\s\\u00a0]*)?|[\\s\\u00a0]{2,}|[_)}\\]|;,][\\s\\u00a0]*)";
const LABEL_BLANK_RE = new RegExp(`${LABEL_BEFORE}(${SYN_ALT})(?:\\s*\\([^)]{0,20}\\))?[\\s\\u00a0]*[:：–—][\\s\\u00a0]*(${BLANK})`, 'gi');
const LABEL_END_RE = new RegExp(`^([\\s\\u00a0]*(?:\\d+[.)][\\s\\u00a0]*)?(?:${SYN_ALT})(?:\\s*\\([^)]{0,20}\\))?[\\s\\u00a0]*[:：])[\\s\\u00a0]*$`, 'i');
const LABEL_CELL_RE = new RegExp(`^[\\s\\u00a0]*(?:\\d+[.)][\\s\\u00a0]*)?(${SYN_ALT})(?:\\s*\\([^)]{0,20}\\))?[\\s\\u00a0]*[:：]?[\\s\\u00a0]*$`, 'i');
const BRACKET_RE = /\[\s*([^[\]\n]{2,40}?)\s*\]|<<\s*([^<>\n]{2,40}?)\s*>>|«\s*([^«»\n]{2,40}?)\s*»|\{\{\s*([^{}\n]{2,40}?)\s*\}\}|\{\s*([^{}\n]{2,40}?)\s*\}/g;
const BLANK_RE = new RegExp(BLANK, 'g');

/**
 * Field key for a label in a part of the letter, or null.
 * `where`: 'details' (default), 'signatory', 'ack', 'review'.
 */
function fieldFor(label, where, type, state, { exactKey = false } = {}) {
  if (where === 'review') return null;
  const n = normLabel(label);
  let key = exactKey && LETTER_FIELDS[type]?.some((f) => f.key === n.replace(/ /g, '_')) ? n.replace(/ /g, '_') : SYN_TO_KEY.get(n);
  if (!key) return null;
  const isName = n === 'name';
  if (where === 'signatory') {
    if (isName) key = 'signatory_name';
    else if (key === 'designation') key = 'signatory_designation';
  }
  if (where === 'ack' && !['employee_name', 'employee_id', 'designation', 'department'].includes(key)) return null;
  if (key === 'letter_date' && where === 'details' && n === 'date') {
    if (state.dateUsed) return null;
    state.dateUsed = true;
  }
  if (key === 'PERIOD') key = isPipType(type) ? 'pip_start' : 'period_from';
  if (isPipType(type) && key === 'period_from') key = 'pip_start';
  return LETTER_FIELDS[type]?.some((f) => f.key === key) ? key : null;
}

/**
 * Runs `find` over a line again and again (after each replacement), so
 * several blanks on one line are all handled. `find(text, from)` returns
 * { from, to, text } or null; `next` says where to look after a miss.
 */
function rewriteLine(line, re, decide) {
  let cursor = 0;
  for (let guard = 0; guard < 50; guard++) {
    const text = segText(line);
    re.lastIndex = cursor;
    const m = re.exec(text);
    if (!m) break;
    const r = decide(m, text);
    if (r) {
      line = spliceLine(line, r.from, r.to, r.text);
      cursor = r.from + r.text.length;
    } else cursor = m.index + Math.max(1, m[0].length);
  }
  return line;
}

/** Fills the blanks of one line; `ctx` = { where, type, state, filled, assigned }. */
function fillLine(line, ctx) {
  const { type, state, filled } = ctx;
  const where = ctx.where;
  const put = (key) => { filled.add(key); ctx.assigned.add(key); return `{{${key}}}`; };

  // [Employee Name], <<Emp Code>>, «Department», {{designation}}, Word merge fields.
  line = rewriteLine(line, BRACKET_RE, (m) => {
    const inner = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
    if (!/[a-z]/i.test(inner)) return null;
    const key = fieldFor(inner, where === 'review' ? 'review' : where, type, state, { exactKey: true });
    return key ? { from: m.index, to: m.index + m[0].length, text: put(key) } : null;
  });

  // Label: ______ (anywhere on the line, several per line).
  line = rewriteLine(line, LABEL_BLANK_RE, (m) => {
    const key = fieldFor(m[1], where, type, state);
    if (!key) return null;
    const blankAt = m.index + m[0].length - m[2].length;
    return { from: blankAt, to: blankAt + m[2].length, text: put(key) };
  });

  // "Label:" with nothing after it (not in a table's label cell: the cell
  // beside it already got the field).
  if (!ctx.labelCell) {
    const text = segText(line);
    const m = LABEL_END_RE.exec(text);
    if (m) {
      const label = m[1].replace(/^[\s\u00a0]*(?:\d+[.)][\s\u00a0]*)?/, '').replace(/[\s\u00a0]*[:：]$/, '');
      const key = fieldFor(label, where, type, state);
      if (key) line = spliceLine(line, text.length, text.length, (/\s$/.test(text) ? '' : ' ') + put(key));
    }
  }

  if (where === 'review' || where === 'ack') return line;

  // Dear ______,   /   Dear,
  {
    const text = segText(line);
    const m = /^([\s\u00a0]*dear[\s\u00a0]+(?:(?:mr|ms|mrs|miss|sir|madam)\.?[\s\u00a0]*)?)(?:_{2,}|\.{4,}|…{2,})?([\s\u00a0]*,?[\s\u00a0]*)$/i.exec(text);
    const bare = /^[\s\u00a0]*dear[\s\u00a0]*,?[\s\u00a0]*$/i.test(text);
    if ((m && m[0] !== m[1] + m[2]) || bare) {
      const from = bare ? text.search(/dear/i) + 4 : m[1].length;
      const to = bare ? text.replace(/[\s\u00a0,]*$/, '').length : text.length - m[2].length;
      line = spliceLine(line, from, to, (bare ? ' ' : '') + put('employee_name'));
    }
  }

  // Blanks inside a sentence: "a ___-day PIP effective from ____ to ____".
  line = rewriteLine(line, BLANK_RE, (m, text) => {
    const before = text.slice(Math.max(0, m.index - 30), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 12);
    let key = null;
    if (isPipType(type) && /^[\s\u00a0]*-?[\s\u00a0]*days?\b/i.test(after)) key = 'pip_duration_days';
    else if (/\b(from|w\.?\s?e\.?\s?f\.?|effective)[\s\u00a0]*[:：]?[\s\u00a0]*$/i.test(before)) key = isPipType(type) ? 'pip_start' : 'period_from';
    else if (/\b(to|till|until|through)[\s\u00a0]*[:：]?[\s\u00a0]*$/i.test(before)) {
      const start = isPipType(type) ? 'pip_start' : 'period_from';
      if (ctx.assigned.has(start) || new RegExp(`\\{\\{${start}\\}\\}`).test(before)) key = isPipType(type) ? 'pip_end' : 'period_to';
    } else if (LETTER_FIELDS[type]?.some((f) => f.key === 'reply_by') && /\bby[\s\u00a0]*$/i.test(before)) key = 'reply_by';
    return key ? { from: m.index, to: m.index + m[0].length, text: put(key) } : null;
  });
  return line;
}

const SIGNATORY_CUE = /authori[sz]ed\s+signatory|^\s*(yours\s+(sincerely|faithfully|truly)|warm\s+regards|best\s+regards|kind\s+regards|regards|sincerely)\b|^\s*for\s+(?:m\/s\.?\s*)?.{2,70}(pvt|private|ltd|limited|llp|inc|company|jewellers|co\.|\])/i;
const ACK_CUE = /acknowledg/i;
const REVIEW_CUE = /review\s+record|to\s+be\s+completed\s+by|final\s+assessment|for\s+office\s+use/i;

/** Where in the letter a paragraph moves us to. */
function nextWhere(where, text) {
  const t = text.trim();
  if (!t) return where;
  if (REVIEW_CUE.test(t) && t.length <= 120) return 'review';
  if (ACK_CUE.test(t) && (t.length <= 60 || t === t.toUpperCase())) return where === 'review' ? where : 'ack';
  if (where === 'details' && SIGNATORY_CUE.test(t) && t.length <= 90) return 'signatory';
  return where;
}

function fillParagraph(p, ctx) {
  ctx.assigned = new Set();
  p.segs = joinLines(splitLines(p.segs).map((line) => fillLine(line, ctx)));
}

/** Puts `text` in place of the first blank in these blocks; true if there was one. */
function replaceFirstBlank(blocks, text) {
  for (const b of blocks) {
    if (b.kind !== 'p') continue;
    const lines = splitLines(b.segs);
    for (let li = 0; li < lines.length; li++) {
      const m = new RegExp(BLANK).exec(segText(lines[li]));
      if (!m) continue;
      lines[li] = spliceLine(lines[li], m.index, m.index + m[0].length, text);
      b.segs = joinLines(lines);
      return true;
    }
  }
  return false;
}

function fillTable(t, ctx) {
  for (const row of t.rows) {
    // | Label | (blank) |  → the blank cell gets the field.
    // | Label | ____ Days |  → its first blank does; the rest of the cell
    // (a second blank after "to"…) is filled like any other line.
    for (let i = 0; i < row.length - 1; i++) {
      const label = row[i].blocks.map(blockText).join(' ');
      const m = LABEL_CELL_RE.exec(label);
      if (!m) continue;
      row[i].labelCell = true; // never add a field inside the label itself
      const next = row[i + 1];
      const nextText = next.blocks.map(blockText).join(' ');
      const blankOnly = BLANK_ONLY.test(nextText);
      if (!blankOnly && !new RegExp(BLANK).test(nextText)) continue; // a sample value: leave it
      const key = fieldFor(m[1], ctx.where, ctx.type, ctx.state);
      if (!key) continue;
      ctx.filled.add(key);
      if (blankOnly) next.blocks = [{ kind: 'p', tag: 'p', align: '', list: null, segs: [{ t: `{{${key}}}`, b: false, i: false, u: false }] }];
      else replaceFirstBlank(next.blocks, `{{${key}}}`);
      i += 1;
    }
    for (const cell of row) {
      ctx.labelCell = !!cell.labelCell;
      fillBlocks(cell.blocks, ctx);
      ctx.labelCell = false;
    }
  }
}

function fillBlocks(blocks, ctx) {
  for (const b of blocks) {
    if (b.kind === 'p') {
      ctx.where = nextWhere(ctx.where, paraText(b));
      fillParagraph(b, ctx);
    } else if (b.kind === 'table') fillTable(b, ctx);
  }
}

// The list the letter's concerns / attendance dates go into.
const LIST_SPOTS = {
  pip: { key: 'performance_concerns', heading: /areas?\s+(?:of\s+)?(?:improvement|concern)|performance\s+(?:concerns|gaps|issues|deficienc)|concerns?\s+identified|improvement\s+areas/i },
  attendance_warning: { key: 'attendance_details', heading: /attendance\s+(?:details|record|summary|dates)|details\s+of\s+(?:absence|attendance)|dates?\s+of\s+absence/i },
};
LIST_SPOTS.pip_review = LIST_SPOTS.pip;
LIST_SPOTS.warning_first = LIST_SPOTS.attendance_warning;
LIST_SPOTS.warning_final = LIST_SPOTS.attendance_warning;

function placeList(blocks, type, filled, notes) {
  const spot = LIST_SPOTS[type];
  if (!spot || filled.has(spot.key)) return blocks;
  const label = LETTER_FIELDS[type].find((f) => f.key === spot.key).label;
  const at = blocks.findIndex((b) => b.kind === 'p' && paraText(b).length <= 140 && spot.heading.test(paraText(b)));
  if (at < 0) {
    notes.push(`No place for “${label}” was found, so it will not print in the letter. Put the cursor where it belongs and add it with “Insert employee field”.`);
    return blocks;
  }
  let j = at + 1;
  const intro = blocks[j];
  if (intro?.kind === 'p' && !intro.list && paraText(intro).trim() && paraText(intro).length < 300
    && (/[:：]\s*$/.test(paraText(intro)) || /following/i.test(paraText(intro)))) j += 1;
  let k = j;
  let examples = 0;
  while (k < blocks.length && k - j < 20) {
    const b = blocks[k];
    if (b.kind !== 'p') break;
    const t = paraText(b).replace(/^[\s\u00a0]*(?:\d+[.)]|[•●▪◦*-])[\s\u00a0]*/, '');
    if (b.list && !BLANK_ONLY.test(t)) { examples += 1; break; }
    if (b.list || (t.trim() && BLANK_ONLY.test(t))) { k += 1; continue; }
    break;
  }
  if (examples) notes.push(`The format already lists some points under “${paraText(blocks[at]).trim()}”. They stay in every letter, below the ones you type — delete them if they were only examples.`);
  filled.add(spot.key);
  return [...blocks.slice(0, j), { kind: 'raw', html: `<div>{{${spot.key}}}</div>` }, ...blocks.slice(k)];
}

// ── Blocks → HTML ────────────────────────────────────────────────────────────
const segsHtml = (segs) => segs.map((s) => {
  if (s.br) return '<br>';
  let h = esc(s.t);
  if (s.u) h = `<u>${h}</u>`;
  if (s.i) h = `<em>${h}</em>`;
  if (s.b) h = `<strong>${h}</strong>`;
  return h;
}).join('');

const isEmptyPara = (b) => b.kind === 'p' && !b.list && !paraText(b).replace(/[\s\u00a0]/g, '');

function blocksHtml(blocks, { inCell = false } = {}) {
  // No run of empty lines longer than one; none at the start or the end.
  const list = [];
  for (const b of blocks) {
    if (isEmptyPara(b) && (!list.length || isEmptyPara(list[list.length - 1]))) continue;
    list.push(b);
  }
  while (list.length && isEmptyPara(list[list.length - 1])) list.pop();

  const out = [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (b.kind === 'raw') { out.push(b.html); continue; }
    if (b.kind === 'table') { out.push(tableHtml(b)); continue; }
    if (b.list) {
      const items = [];
      while (i < list.length && list[i].kind === 'p' && list[i].list) {
        const it = list[i];
        items.push(`<li${it.list.level ? ` style="margin-left:${it.list.level * 18}px"` : ''}>${segsHtml(it.segs) || '<br>'}</li>`);
        i += 1;
      }
      i -= 1;
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    const styles = [];
    if (b.align) styles.push(`text-align:${b.align}`);
    if (b.indent) styles.push(`margin-left:${b.indent * 18}px`);
    if (inCell) styles.push('margin:0');
    const inner = segsHtml(b.segs) || '<br>';
    out.push(`<${b.tag}${styles.length ? ` style="${styles.join(';')}"` : ''}>${inner}</${b.tag}>`);
  }
  return out.join('\n');
}

function tableHtml(t) {
  const attrs = t.bordered
    ? 'style="border-collapse:collapse;width:100%" border="1" cellpadding="6"'
    : 'style="border-collapse:collapse" cellpadding="3"';
  const rows = t.rows.map((r) => `<tr>${r.map((c) => (c.merged ? '<td></td>'
    : `<td${c.colspan > 1 ? ` colspan="${c.colspan}"` : ''} style="vertical-align:top">${blocksHtml(c.blocks, { inCell: true })}</td>`)).join('')}</tr>`);
  return `<table ${attrs}>${rows.join('')}</table>`;
}

// ── Public API ───────────────────────────────────────────────────────────────
/**
 * Word XML parts → { html, filled: [field labels], notes: [messages] }.
 * `parts`: { documentXml, numberingXml?, hasHeaderText? }.
 */
export function wordToLetterFormat(parts, type) {
  const stats = { pictures: 0 };
  const doc = parseXml(parts.documentXml);
  const body = kid(kid(doc, 'w:document'), 'w:body');
  if (!body) throw new Error('This is not a Word document');
  let blocks = convertBody(body, readNumbering(parts.numberingXml), stats);

  const filled = new Set();
  const notes = [];
  const ctx = { type, where: 'details', state: { dateUsed: false }, filled, assigned: new Set() };
  fillBlocks(blocks, ctx);
  blocks = placeList(blocks, type, filled, notes);

  const html = blocksHtml(blocks);
  const unknown = [...new Set([...html.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))]
    .filter((k) => !LETTER_FIELDS[type]?.some((f) => f.key === k));
  if (unknown.length) notes.push(`Not an employee field: ${unknown.map((k) => `{{${k}}}`).join(', ')} — change or delete it before saving.`);
  if (stats.pictures) notes.push(`${stats.pictures} picture${stats.pictures > 1 ? 's' : ''} in the Word file (logo, signature…) ${stats.pictures > 1 ? 'were' : 'was'} left out.`);
  if (parts.hasHeaderText) notes.push('The Word file’s header and footer are not copied — the letter is printed on the company letterhead set up in CrewCore.');

  const order = (LETTER_FIELDS[type] || []).map((f) => f.key);
  const labels = order.filter((k) => filled.has(k)).map((k) => LETTER_FIELDS[type].find((f) => f.key === k).label);
  return { html, filled: labels, notes };
}

/** A .docx file's bytes → wordToLetterFormat(). */
export async function importDocxLetterFormat(bytes, type) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!(b[0] === 0x50 && b[1] === 0x4b)) throw new Error('This is not a .docx file — save it in Word as “Word Document (.docx)”');
  const zip = await JSZip.loadAsync(b);
  const main = zip.file('word/document.xml');
  if (!main) throw new Error('This is not a Word document');
  const numbering = zip.file('word/numbering.xml');
  let hasHeaderText = false;
  for (const name of Object.keys(zip.files).filter((n) => /^word\/(header|footer)\d*\.xml$/.test(n))) {
    const xml = await zip.file(name).async('string');
    if (/<w:t[\s>][^<]*\S/.test(xml) || /<w:drawing|<w:pict/.test(xml)) { hasHeaderText = true; break; }
  }
  return wordToLetterFormat({
    documentXml: await main.async('string'),
    numberingXml: numbering ? await numbering.async('string') : '',
    hasHeaderText,
  }, type);
}
