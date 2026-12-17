import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { letterDocx, letterBodyXml, parseHtml } from '../../src/lib/letterDocx.js';
import { importDocxLetterFormat } from '../../src/lib/letterFormatImport.js';
import {
  ISSUABLE_TYPE_KEYS, defaultTemplateFor, blankLetterHtml, renderLetter, buildLetterFields,
} from '../../src/lib/hrLetters.js';

// HR letters download as Word files (16 Dec 2026): the formats as templates
// (blank, or with their {{fields}}) and letters issued to someone.

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const textOf = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const wellFormed = (xml) => {
  // every opened element is closed, in order
  const stack = [];
  for (const m of xml.matchAll(/<(\/?)([A-Za-z][\w:.-]*)\b[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) assert.equal(stack.pop(), m[2]);
    else stack.push(m[2]);
  }
  assert.deepEqual(stack, []);
};

test('html reader: void tags, entities, attributes', () => {
  const root = parseHtml('<p style="text-align:center">A &amp; B<br>C&nbsp;D</p><hr><table border="1"><tr><td colspan="2">x</td></tr></table>');
  assert.equal(root.children.length, 3);
  const [p, hr, table] = root.children;
  assert.equal(p.attrs.style, 'text-align:center');
  assert.deepEqual(p.children.map((c) => c.text ?? c.tag), ['A & B', 'br', 'C D']);
  assert.equal(hr.tag, 'hr');
  assert.equal(table.children[0].children[0].attrs.colspan, '2');
});

test('body: paragraphs, formatting, lists, tables', () => {
  const { xml, orderedLists } = letterBodyXml(
    '<h2 style="text-align:center;text-decoration:underline">TITLE</h2><p>Dear <strong>Ravi</strong>,</p>'
    + '<ul><li><strong>Quality:</strong> be accurate</li></ul><ol><li>one</li></ol><ol><li>again one</li></ol>'
    + '<table border="1" style="width:100%"><tr><th style="background:#f8ecd9">Days</th><td>3</td></tr></table>',
  );
  wellFormed(`<w:body>${xml}</w:body>`);
  assert.match(xml, /<w:jc w:val="center"\/>.*<w:b\/><w:u w:val="single"\/>.*TITLE/);
  assert.match(xml, /<w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Ravi<\/w:t><\/w:r>/);
  assert.match(xml, /<w:numId w:val="1"\/>.*Quality:/);
  assert.equal(orderedLists, 2); // each numbered list restarts at 1
  assert.match(xml, /<w:numId w:val="2"\/>[\s\S]*one[\s\S]*<w:numId w:val="3"\/>[\s\S]*again one/);
  assert.match(xml, /<w:shd w:val="clear" w:color="auto" w:fill="F8ECD9"\/>/);
  assert.match(xml, /<w:tblW w:w="5000" w:type="pct"\/>/);
});

test('whitespace between tags is not text; spaces inside a line are kept', () => {
  const { xml } = letterBodyXml('<p>\n  Effective from <strong>01/12/2026</strong> to 30/12/2026  \n</p>\n\n<p>Next</p>');
  const texts = [...xml.matchAll(/<w:t xml:space="preserve">([^<]*)<\/w:t>/g)].map((m) => m[1]);
  assert.deepEqual(texts, ['Effective from ', '01/12/2026', ' to 30/12/2026', 'Next']);
});

test('the .docx package: letterhead behind the text on every page, print margins', async () => {
  const bytes = await letterDocx({ bodyHtml: '<p>Hello</p>', letterhead: 'raniwala', letterheadPng: PNG });
  const zip = await JSZip.loadAsync(bytes);
  for (const f of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/header1.xml', 'word/_rels/header1.xml.rels', 'word/media/letterhead.png']) {
    assert.ok(zip.file(f), f);
  }
  const doc = await zip.file('word/document.xml').async('string');
  assert.match(doc, /<w:headerReference w:type="default" r:id="rIdHeader"\/>/);
  assert.match(doc, /<w:pgMar w:top="3288" w:right="1247" w:bottom="3061" w:left="1247"/);
  assert.match(await zip.file('word/header1.xml').async('string'), /behindDoc="1"/);
  for (const f of ['word/document.xml', 'word/header1.xml', 'word/numbering.xml', 'word/styles.xml']) wellFormed(await zip.file(f).async('string'));

  const plain = await JSZip.loadAsync(await letterDocx({ bodyHtml: '<p>Hello</p>', letterhead: 'raniwala', letterheadPng: null }));
  assert.equal(plain.file('word/header1.xml'), null); // no image: a plain page
});

for (const lh of [null, 'raniwala']) {
  for (const type of ISSUABLE_TYPE_KEYS) {
    test(`${type} format (${lh || 'general'}): Word with {{fields}} reads back with the same fields`, async () => {
      const tpl = defaultTemplateFor(type, lh);
      const bytes = await letterDocx({ bodyHtml: tpl, letterhead: lh, letterheadPng: lh ? PNG : null });
      const back = await importDocxLetterFormat(bytes, type);
      const keys = (h) => [...new Set([...h.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))].sort();
      assert.deepEqual(keys(back.html), keys(tpl));
      // the words are all there
      const words = (h) => textOf(h.replace(/\{\{\s*\w+\s*\}\}/g, ' ')).split(' ').filter((w) => /[a-z]/i.test(w));
      const got = new Set(words(back.html));
      assert.deepEqual(words(tpl).filter((w) => !got.has(w)), []);
    });

    test(`${type} blank template (${lh || 'general'}): no {{fields}} left, lines to fill in, company printed`, async () => {
      const blank = blankLetterHtml(defaultTemplateFor(type, lh), type, { companyName: 'Raniwala Jewellers Pvt. Ltd.' });
      assert.doesNotMatch(blank, /\{\{/);
      assert.match(blank, /__________/);
      assert.match(blank, /For Raniwala Jewellers Pvt\. Ltd\./);
      const zip = await JSZip.loadAsync(await letterDocx({ bodyHtml: blank, letterhead: lh, letterheadPng: lh ? PNG : null }));
      const doc = await zip.file('word/document.xml').async('string');
      wellFormed(doc);
      assert.match(doc, /__________/);
    });
  }
}

test('a letter issued to someone downloads with their details', async () => {
  const emp = { first_name: 'Ravi', last_name: 'Kumar', employee_id: 'RJ-101', designation: 'Sales Executive', department: 'Sales' };
  const html = renderLetter(defaultTemplateFor('pip', 'raniwala'), buildLetterFields({
    type: 'pip', emp, managerName: 'Asha Mehta', companyName: 'Raniwala Jewellers Pvt. Ltd.',
    common: { letter_date: '2026-12-16', pip_start: '2026-12-16', pip_duration_days: 30, signatory_name: 'HR Head' },
    own: { concerns: 'Sales target not met\nLate reports' },
  }));
  const zip = await JSZip.loadAsync(await letterDocx({ bodyHtml: html, letterhead: 'raniwala', letterheadPng: PNG }));
  const doc = await zip.file('word/document.xml').async('string');
  for (const s of ['Ravi Kumar', 'RJ-101', 'Asha Mehta', '16/12/2026', '14/01/2027', 'Sales target not met', 'Late reports']) assert.ok(doc.includes(s), s);
  assert.doesNotMatch(doc, /\{\{/);
});
