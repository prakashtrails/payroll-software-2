// An issued HR letter (PIP / Attendance Warning) as an A4 PDF, on the
// company letterhead — the same pages as Print / PDF (printableLetterHtml),
// made in the browser so the hr-letter-email function can attach it to the
// email the employee and their reporting manager get (9 Dec 2026).
//
// The letter's top-level blocks are measured off screen and put on pages
// whole (a paragraph or list is never cut in half unless it is taller than
// a page on its own); each page's text is drawn as an image and the
// letterhead (a full-page PNG with a transparent middle) laid over it, the
// way the print page lays its fixed letterhead over the text.
import { LETTERHEADS, topLevelBlocks } from './hrLetters.js';

const PX_PER_MM = 96 / 25.4;
const PAGE_W = 210;
const PAGE_H = 297;
const SCALE = 2;

/** Page margins in mm: [top, side, bottom] — the same as printableLetterHtml. */
const marginsFor = (lh) => (lh ? [58, 22, 54] : [18, 18, 16]);

const LETTER_CSS = `
html,body{margin:0;padding:0;background:#fff}
body{font-family:Cambria,Georgia,'Times New Roman',serif;font-size:12.5px;line-height:1.5;color:#111}
.blk{display:flow-root}
#m h1,#m h2,#m h3{margin:0 0 10px}
#m p{margin:0 0 8px}
#m ul,#m ol{margin:0 0 8px;padding-left:22px}
#m hr{border:0;border-top:1px dashed #bbb;margin:14px 0}
#m table{border-collapse:collapse}
`;

async function imageDataUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Letterhead image not found (${res.status})`);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

const textOf = (html) => String(html || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * A heading block — <h1>…<h4>, or a short paragraph that is all bold
 * ("<p><strong>4. Outcome of the PIP</strong></p>") — stays on the page of
 * the block after it.
 */
export function isHeadingBlock(html) {
  const b = String(html || '').trim();
  if (/^<h[1-6]\b/i.test(b)) return true;
  if (!/^<p\b/i.test(b)) return false;
  const all = textOf(b);
  const bold = textOf((b.match(/<(strong|b)\b[^>]*>[\s\S]*?<\/\1>/gi) || []).join(' '));
  return !!all && all.length <= 120 && bold === all;
}

/**
 * Groups block heights (px) into pages of at most `pageH` px each.
 * `keepWithNext[i]` moves block i to the next page when the block after it
 * would not fit with it (a heading left alone at the foot of a page).
 */
export function paginateBlocks(heights, pageH, keepWithNext = []) {
  const pages = [];
  let cur = [];
  let used = 0;
  heights.forEach((h, i) => {
    const withNext = keepWithNext[i] && i + 1 < heights.length ? heights[i + 1] : 0;
    if (cur.length && (used + h > pageH || (withNext && used + h + withNext > pageH && h + withNext <= pageH))) {
      pages.push(cur); cur = []; used = 0;
    }
    cur.push(i);
    used += h;
  });
  if (cur.length) pages.push(cur);
  return pages;
}

/**
 * Builds the PDF. Returns { base64, blob } (base64 without the data: prefix).
 * Browser only.
 */
export async function letterPdf({ bodyHtml, letterhead }) {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')]);
  const lh = LETTERHEADS[letterhead] || null;
  const [top, side, bottom] = marginsFor(lh);
  const contentWmm = PAGE_W - side * 2;
  const contentHmm = PAGE_H - top - bottom;
  const contentHpx = contentHmm * PX_PER_MM;
  const lhData = lh ? await imageDataUrl(lh.a4) : null;

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = `position:fixed;left:-12000px;top:0;width:${Math.ceil(PAGE_W * PX_PER_MM)}px;height:1200px;border:0;visibility:hidden`;
  document.body.appendChild(iframe);
  try {
    const doc = iframe.contentDocument;
    doc.open();
    doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>${LETTER_CSS}</style></head><body><div id="m" style="width:${contentWmm}mm;background:#fff"></div></body></html>`);
    doc.close();
    if (doc.fonts?.ready) await doc.fonts.ready;
    const box = doc.getElementById('m');
    const blocks = topLevelBlocks(bodyHtml);
    box.innerHTML = blocks.map((b) => `<div class="blk">${b}</div>`).join('');
    const heights = [...box.children].map((el) => el.getBoundingClientRect().height);
    const groups = paginateBlocks(heights, contentHpx, blocks.map(isHeadingBlock));

    const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
    let first = true;
    const newPage = () => {
      if (!first) pdf.addPage();
      first = false;
    };
    const overlay = () => {
      if (lhData) pdf.addImage(lhData, 'PNG', 0, 0, PAGE_W, PAGE_H, 'letterhead', 'FAST');
    };

    for (const group of (groups.length ? groups : [[]])) {
      box.innerHTML = group.map((i) => `<div class="blk">${blocks[i]}</div>`).join('') || '&nbsp;';
      const canvas = await html2canvas(box, { scale: SCALE, backgroundColor: '#ffffff', logging: false, useCORS: true });
      const mmPerCanvasPx = contentWmm / canvas.width;
      const sliceHpx = Math.floor(contentHmm / mmPerCanvasPx);
      // Normally one slice; a single block taller than a page runs on.
      for (let y = 0; y < canvas.height; y += sliceHpx) {
        const h = Math.min(sliceHpx, canvas.height - y);
        const part = document.createElement('canvas');
        part.width = canvas.width;
        part.height = h;
        part.getContext('2d').drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
        newPage();
        pdf.addImage(part.toDataURL('image/jpeg', 0.85), 'JPEG', side, top, contentWmm, h * mmPerCanvasPx);
        overlay();
      }
    }

    const dataUri = pdf.output('datauristring');
    return { base64: dataUri.slice(dataUri.indexOf(',') + 1), blob: pdf.output('blob') };
  } finally {
    iframe.remove();
  }
}

const safeName = (s) => String(s || 'Letter').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();

/** Saves the letter as a PDF to the browser's downloads. */
export async function downloadLetterPdf({ bodyHtml, letterhead, fileName }) {
  const { blob } = await letterPdf({ bodyHtml, letterhead });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName(fileName)}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
