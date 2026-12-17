// HR letters as Word files (.docx), 16 Dec 2026 (Raniwala): HR downloads the
// PIP, PIP Review Record and Verbal / Written Warning formats as templates,
// and any letter issued to someone, to edit or fill in Word.
//
// The letter HTML (the same simple tags the formats use: headings,
// paragraphs, bold/italic/underline, lists, tables, rules) is turned into
// WordprocessingML here, so the file is real Word text — editable, and read
// back by "Upload Word format" (letterFormatImport.js). The company
// letterhead (the full A4 PNG with a transparent middle) goes in the page
// header, behind the text, on every page; the page margins are the print
// page's, so the text sits between the logo and the address block.
//
// Pure apart from JSZip (no DOM): runs in the browser and the unit tests.
import JSZip from 'jszip';
import { LETTERHEADS } from './hrLetters.js';

// ── A small HTML reader ──────────────────────────────────────────────────────
const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'input', 'wbr', 'col']);
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', bull: '•' };
const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
  const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(code) ? String.fromCodePoint(code) : m;
});

function parseAttrs(s) {
  const a = {};
  String(s || '').replace(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g, (_, k, v1, v2, v3) => {
    a[k.toLowerCase()] = decode(v1 ?? v2 ?? v3 ?? '');
    return '';
  });
  return a;
}

/** HTML → { tag, attrs, children } tree (text nodes are { text }). */
export function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</g;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const top = stack[stack.length - 1];
    if (m[0].startsWith('<!--')) continue;
    if (m[2]) {
      const tag = m[2].toLowerCase();
      if (m[1]) {
        for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === tag) { stack.length = i; break; }
      } else {
        const node = { tag, attrs: parseAttrs(m[3].replace(/\/\s*$/, '')), children: [] };
        top.children.push(node);
        if (!VOID.has(tag) && !/\/\s*$/.test(m[3])) stack.push(node);
      }
    } else top.children.push({ text: decode(m[4] ?? m[0]) });
  }
  return root;
}

const styleOf = (node) => {
  const out = {};
  for (const part of String(node?.attrs?.style || '').split(';')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim().toLowerCase();
  }
  return out;
};

// ── WordprocessingML pieces ──────────────────────────────────────────────────
const xmlEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  // characters XML 1.0 does not allow
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

const TWIP_PER_MM = 1440 / 25.4;
const tw = (mm) => Math.round(mm * TWIP_PER_MM);
const PAGE = { w: tw(210), h: tw(297) };
/** [top, side, bottom] in mm — the same margins as the print page and the PDF. */
const marginsFor = (lh) => (lh ? [58, 22, 54] : [18, 18, 16]);
const EMU_PER_MM = 36000;

const INLINE = new Set(['b', 'strong', 'i', 'em', 'u', 'span', 'a', 'font', 'small', 'sub', 'sup', 'br', 'code', 'mark', 'label']);
const HEADING_SIZE = { h1: 32, h2: 28, h3: 24, h4: 22, h5: 22, h6: 22 };
const ALIGN = { center: 'center', right: 'right', justify: 'both', left: 'left' };
const hexColor = (v) => {
  const m = /#([0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(v || '');
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return h.toUpperCase();
};

/** Text and line breaks under a node, with the formatting they carry. */
function collectSegs(nodes, fmt, out) {
  for (const n of nodes) {
    if (n.text != null) { out.push({ t: n.text, ...fmt }); continue; }
    if (n.tag === 'br') { out.push({ br: true }); continue; }
    if (n.tag === 'img' || n.tag === 'hr') continue;
    const st = styleOf(n);
    const f = { ...fmt };
    if (n.tag === 'b' || n.tag === 'strong' || /bold|[6-9]00/.test(st['font-weight'] || '')) f.b = true;
    if (n.tag === 'i' || n.tag === 'em' || st['font-style'] === 'italic') f.i = true;
    if (n.tag === 'u' || /underline/.test(st['text-decoration'] || '')) f.u = true;
    collectSegs(n.children, f, out);
  }
  return out;
}

/** Runs of a paragraph: HTML whitespace collapsed, none at the start or end. */
function runsXml(segs, size) {
  const list = [];
  for (const s of segs) {
    if (s.br) { list.push(s); continue; }
    const t = s.t.replace(/[ \t\r\n\f]+/g, ' ');
    const prev = list[list.length - 1];
    const text = prev && !prev.br && / $/.test(prev.t) ? t.replace(/^ /, '') : t;
    if (text) list.push({ ...s, t: text });
  }
  const firstText = list.find((s) => !s.br);
  if (firstText) firstText.t = firstText.t.replace(/^ /, '');
  for (let i = list.length - 1; i >= 0; i--) if (!list[i].br) { list[i].t = list[i].t.replace(/ $/, ''); break; }
  while (list.length && list[list.length - 1].br) list.pop();
  return list.map((s) => {
    if (s.br) return '<w:r><w:br/></w:r>';
    if (!s.t) return '';
    const rPr = [s.b && '<w:b/>', s.i && '<w:i/>', s.u && '<w:u w:val="single"/>', size && `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`].filter(Boolean).join('');
    return `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${xmlEsc(s.t)}</w:t></w:r>`;
  }).join('');
}

const hasText = (segs) => segs.some((s) => s.br || /\S/.test(s.t));

/** One paragraph. `o`: { align, size, bold, numId, ilvl, indent, inCell, keepNext, before, after, border } */
function paraXml(segs, o = {}) {
  const pPr = [];
  if (o.keepNext) pPr.push('<w:keepNext/>');
  if (o.numId) pPr.push(`<w:numPr><w:ilvl w:val="${o.ilvl || 0}"/><w:numId w:val="${o.numId}"/></w:numPr>`);
  if (o.border) pPr.push('<w:pBdr><w:bottom w:val="dashed" w:sz="4" w:space="1" w:color="BBBBBB"/></w:pBdr>');
  pPr.push(`<w:spacing w:before="${o.before || 0}" w:after="${o.after ?? (o.inCell ? 0 : 120)}"/>`);
  if (o.indent) pPr.push(`<w:ind w:left="${o.indent}"/>`);
  if (o.align && o.align !== 'left') pPr.push(`<w:jc w:val="${o.align}"/>`);
  const withFmt = o.bold || o.underline ? segs.map((s) => (s.br ? s : { ...s, b: s.b || o.bold, u: s.u || o.underline })) : segs;
  return `<w:p><w:pPr>${pPr.join('')}</w:pPr>${runsXml(withFmt, o.size)}</w:p>`;
}

/** Converts block-level HTML into Word body XML. */
class Converter {
  constructor() {
    this.lists = []; // numbered lists, each its own w:num so numbering restarts
  }

  blocks(nodes, ctx = {}) {
    const out = [];
    let pending = [];
    const flush = () => {
      if (pending.length) {
        const segs = collectSegs(pending, {}, []);
        if (hasText(segs)) out.push(paraXml(segs, { align: ctx.align, inCell: ctx.inCell, bold: ctx.bold }));
      }
      pending = [];
    };
    for (const n of nodes) {
      if (n.text != null || INLINE.has(n.tag)) { pending.push(n); continue; }
      flush();
      out.push(...this.block(n, ctx));
    }
    flush();
    return out;
  }

  block(n, ctx) {
    const st = styleOf(n);
    const align = ALIGN[st['text-align']] || ALIGN[n.attrs.align] || ctx.align;
    const px = (v) => (/(\d+)px/.test(v || '') ? Number(/(\d+)px/.exec(v)[1]) : 0);
    const indent = px(st['margin-left']) * 15; // 1px = 15 twips
    const before = ctx.inCell ? 0 : px(st['margin-top']) * 15;
    switch (n.tag) {
      case 'p':
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        const segs = collectSegs(n.children, {}, []);
        const heading = n.tag !== 'p';
        if (!hasText(segs)) return ctx.inCell ? [] : [paraXml([], { inCell: ctx.inCell })];
        return [paraXml(segs, {
          align, indent, before, inCell: ctx.inCell, bold: heading || ctx.bold,
          underline: /underline/.test(st['text-decoration'] || ''),
          size: HEADING_SIZE[n.tag], keepNext: heading, after: heading ? 200 : undefined,
        })];
      }
      case 'ul':
      case 'ol':
        return this.list(n, ctx, 0);
      case 'table':
        return [this.table(n, ctx)];
      case 'hr':
        return [paraXml([], { border: true, after: 200 })];
      case 'img':
      case 'script':
      case 'style':
        return [];
      default: // div, section, thead… — a container
        return this.blocks(n.children, { ...ctx, align });
    }
  }

  list(n, ctx, level) {
    let numId = 1; // bullets share one list
    if (n.tag === 'ol') {
      this.lists.push(true);
      numId = 1 + this.lists.length;
    }
    const out = [];
    for (const li of n.children.filter((c) => c.tag === 'li')) {
      const inline = [];
      const nested = [];
      for (const c of li.children) {
        if (c.tag === 'ul' || c.tag === 'ol') nested.push(c);
        else if (c.tag === 'p' || c.tag === 'div') inline.push(...c.children, { tag: 'br', attrs: {}, children: [] });
        else inline.push(c);
      }
      const st = styleOf(li);
      const extra = /(\d+)px/.test(st['margin-left'] || '') ? Math.min(3, Math.round(Number(/(\d+)px/.exec(st['margin-left'])[1]) / 18)) : 0;
      out.push(paraXml(collectSegs(inline, {}, []), { numId, ilvl: Math.min(8, level + extra), inCell: ctx.inCell, after: ctx.inCell ? 0 : 60 }));
      for (const sub of nested) out.push(...this.list(sub, ctx, level + 1));
    }
    return out;
  }

  table(n, ctx) {
    const rows = [];
    const walk = (node) => {
      for (const c of node.children || []) {
        if (c.tag === 'tr') rows.push(c);
        else if (['thead', 'tbody', 'tfoot'].includes(c.tag)) walk(c);
      }
    };
    walk(n);
    const cellsOf = (tr) => tr.children.filter((c) => c.tag === 'td' || c.tag === 'th');
    const span = (c) => Math.max(1, Number(c.attrs.colspan) || 1);
    const cols = Math.max(1, ...rows.map((r) => cellsOf(r).reduce((s, c) => s + span(c), 0)));
    const st = styleOf(n);
    const bordered = n.attrs.border != null && n.attrs.border !== '0';
    const full = /100%/.test(st.width || n.attrs.width || '');
    const [, side] = marginsFor(ctx.letterhead);
    const content = PAGE.w - tw(side) * 2 - (ctx.inCell ? 400 : 0);

    // Column widths from the longest text in each column (cells spanning one column).
    const textLen = (node) => (node.text != null ? node.text.replace(/\s+/g, ' ').length : (node.children || []).reduce((s, c) => s + textLen(c), 0));
    const longest = Array(cols).fill(4);
    for (const r of rows) {
      let at = 0;
      for (const c of cellsOf(r)) {
        if (span(c) === 1) longest[at] = Math.max(longest[at], Math.min(60, textLen(c)));
        at += span(c);
      }
    }
    let widths = longest.map((len) => len * 115 + 320);
    const sum = widths.reduce((a, b) => a + b, 0);
    if (full || sum > content) widths = widths.map((w) => Math.floor((w / sum) * content));

    const border = bordered ? 'single' : 'nil';
    const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((b) => `<w:${b} w:val="${border}"${bordered ? ' w:sz="4" w:space="0" w:color="000000"' : ''}/>`).join('');
    const tblPr = `<w:tblPr><w:tblW w:w="${full ? 5000 : 0}" w:type="${full ? 'pct' : 'auto'}"/><w:tblBorders>${borders}</w:tblBorders>`
      + `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="${bordered ? 60 : 20}" w:type="dxa"/><w:left w:w="100" w:type="dxa"/>`
      + `<w:bottom w:w="${bordered ? 60 : 20}" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>`;
    const grid = `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;

    const rowsXml = rows.map((r) => {
      let at = 0;
      const cells = cellsOf(r).map((c) => {
        const s = span(c);
        const w = widths.slice(at, at + s).reduce((a, b) => a + b, 0);
        at += s;
        const cst = styleOf(c);
        const fill = hexColor(cst.background || cst['background-color'] || c.attrs.bgcolor);
        const th = c.tag === 'th';
        const tcPr = `<w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${s > 1 ? `<w:gridSpan w:val="${s}"/>` : ''}`
          + `${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}<w:vAlign w:val="${cst['vertical-align'] === 'middle' ? 'center' : 'top'}"/></w:tcPr>`;
        const body = this.blocks(c.children, {
          inCell: true, letterhead: ctx.letterhead, bold: th,
          align: ALIGN[cst['text-align']] || ALIGN[c.attrs.align] || (th ? 'center' : undefined),
        });
        return `<w:tc>${tcPr}${body.join('') || '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p>'}</w:tc>`;
      });
      while (at < cols) { // a short row: pad it so Word keeps the grid
        cells.push(`<w:tc><w:tcPr><w:tcW w:w="${widths[at]}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`);
        at += 1;
      }
      return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cells.join('')}</w:tr>`;
    }).join('');
    // Word needs a paragraph after a table that ends a cell; a small gap after one in the body.
    return `<w:tbl>${tblPr}${grid}${rowsXml}</w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="${ctx.inCell ? 0 : 80}"/></w:pPr></w:p>`;
  }
}

// ── The package ──────────────────────────────────────────────────────────────
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
  + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
  + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
  + 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
  + 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const STYLES = `${XML_HEAD}<w:styles ${NS}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria" w:eastAsia="Cambria" w:cs="Cambria"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-IN"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

const BULLETS = ['•', 'o', '▪'];
function numberingXml(orderedLists) {
  const lvls = (fmt) => Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt === 'bullet' ? 'bullet' : ['decimal', 'lowerLetter', 'lowerRoman'][i % 3]}"/>`
    + `<w:lvlText w:val="${fmt === 'bullet' ? BULLETS[i % 3] : `%${i + 1}.`}"/><w:lvlJc w:val="left"/>`
    + `<w:pPr><w:ind w:left="${360 * (i + 1)}" w:hanging="360"/></w:pPr>${fmt === 'bullet' && i % 3 === 0 ? '<w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/></w:rPr>' : ''}</w:lvl>`).join('');
  const nums = Array.from({ length: orderedLists }, (_, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('');
  return `${XML_HEAD}<w:numbering ${NS}>
<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('bullet')}</w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('decimal')}</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${nums}
</w:numbering>`;
}

/** The letterhead: a full A4 picture behind the text, from the page's top-left corner. */
const LETTERHEAD_HEADER = `${XML_HEAD}<w:hdr ${NS}><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:drawing>
<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="0" behindDoc="1" locked="1" layoutInCell="1" allowOverlap="1">
<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>
<wp:extent cx="${210 * EMU_PER_MM}" cy="${297 * EMU_PER_MM}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>
<wp:docPr id="1" name="Letterhead"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>
<pic:nvPicPr><pic:cNvPr id="1" name="letterhead.png"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:embed="rIdLetterhead"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${210 * EMU_PER_MM}" cy="${297 * EMU_PER_MM}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p></w:hdr>`;

/** The letter body as Word XML (the <w:body> content without the section). */
export function letterBodyXml(bodyHtml, { letterhead = null } = {}) {
  const conv = new Converter();
  const blocks = conv.blocks(parseHtml(bodyHtml).children, { letterhead });
  return { xml: blocks.join('\n'), orderedLists: conv.lists.length };
}

/**
 * The .docx file's bytes (Uint8Array) for a letter.
 * `letterheadPng`: the letterhead's A4 PNG bytes, or null for a plain page.
 */
export async function letterDocx({ bodyHtml, letterhead = null, letterheadPng = null, title = 'Letter' }) {
  const lh = letterheadPng && LETTERHEADS[letterhead] ? letterhead : null;
  const { xml, orderedLists } = letterBodyXml(bodyHtml, { letterhead: lh });
  const [top, side, bottom] = marginsFor(lh);
  const sect = `<w:sectPr>${lh ? '<w:headerReference w:type="default" r:id="rIdHeader"/>' : ''}`
    + `<w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}"/>`
    + `<w:pgMar w:top="${tw(top)}" w:right="${tw(side)}" w:bottom="${tw(bottom)}" w:left="${tw(side)}" w:header="${lh ? 0 : 708}" w:footer="${lh ? 0 : 708}" w:gutter="0"/></w:sectPr>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
${lh ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>\n' : ''}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`);
  zip.file('_rels/.rels', `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`);
  zip.file('docProps/core.xml', `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEsc(title)}</dc:title><dc:creator>CrewCore</dc:creator></cp:coreProperties>`);
  zip.file('word/_rels/document.xml.rels', `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
${lh ? '<Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>\n' : ''}</Relationships>`);
  zip.file('word/styles.xml', STYLES);
  zip.file('word/numbering.xml', numberingXml(orderedLists));
  zip.file('word/document.xml', `${XML_HEAD}<w:document ${NS}><w:body>\n${xml}\n${sect}</w:body></w:document>`);
  if (lh) {
    zip.file('word/header1.xml', LETTERHEAD_HEADER);
    zip.file('word/_rels/header1.xml.rels', `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdLetterhead" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/letterhead.png"/>
</Relationships>`);
    zip.file('word/media/letterhead.png', letterheadPng);
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

// ── Browser: download ────────────────────────────────────────────────────────
export const safeFileName = (s) => String(s || 'Letter').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();

export function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Saves the letter as a Word file, on the company letterhead. Browser only. */
export async function downloadLetterDocx({ bodyHtml, letterhead, fileName }) {
  let letterheadPng = null;
  const lh = LETTERHEADS[letterhead];
  if (lh) {
    const res = await fetch(lh.a4);
    if (res.ok) letterheadPng = new Uint8Array(await res.arrayBuffer()); // no letterhead image: a plain page
  }
  const bytes = await letterDocx({ bodyHtml, letterhead, letterheadPng, title: fileName });
  saveBlob(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), `${safeFileName(fileName)}.docx`);
}
