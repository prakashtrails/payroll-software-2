import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paginateBlocks, isHeadingBlock } from '../../src/lib/letterPdf.js';

// The emailed PDF of an HR letter puts whole blocks (paragraphs, lists) on
// a page; a block only runs over a page when it is taller than one alone.

test('blocks fill a page, then the next block starts a new page', () => {
  assert.deepEqual(paginateBlocks([100, 200, 300, 50], 500), [[0, 1], [2, 3]]);
});

test('a block exactly filling the rest of a page stays on it', () => {
  assert.deepEqual(paginateBlocks([200, 300, 10], 500), [[0, 1], [2]]);
});

test('a block taller than a page gets a page of its own', () => {
  assert.deepEqual(paginateBlocks([100, 900, 100], 500), [[0], [1], [2]]);
});

test('an empty letter has no pages', () => {
  assert.deepEqual(paginateBlocks([], 500), []);
});

test('a heading moves to the next page with the text under it', () => {
  // block 1 is a heading; it fits, but its paragraph would not
  assert.deepEqual(paginateBlocks([400, 40, 200], 500, [false, true, false]), [[0], [1, 2]]);
  // with room for both, it stays
  assert.deepEqual(paginateBlocks([200, 40, 200], 500, [false, true, false]), [[0, 1, 2]]);
});

test('headings are bold-only short paragraphs or h1–h6', () => {
  assert.equal(isHeadingBlock('<p><strong>4. Outcome of the PIP</strong></p>'), true);
  assert.equal(isHeadingBlock('<p style="text-align:center"><strong><u>EMPLOYEE ACKNOWLEDGEMENT</u></strong></p>'), true);
  assert.equal(isHeadingBlock('<h2>Title</h2>'), true);
  assert.equal(isHeadingBlock('<p><strong>Name:</strong> Test Employee</p>'), false);
  assert.equal(isHeadingBlock('<p>Plain text</p>'), false);
  assert.equal(isHeadingBlock('<ul><li><strong>x</strong></li></ul>'), false);
});
