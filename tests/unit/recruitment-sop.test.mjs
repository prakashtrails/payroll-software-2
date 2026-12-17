import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  RECRUITMENT_STAGES, ALL_STAGES, STAGE_TO_STATUS, STAGE_GUIDE, canAdvance, nextStageOf,
  mrfProgress, recruitmentMailCc, candidateMailto, RECRUITMENT_CHECKLIST_DEFAULTS,
  ONBOARDING_CATEGORIES, taskDueDate, groupTasksBySop,
} from '../../src/lib/recruitmentSop.js';

// Raniwala Recruitment SOP, Dec 2026 revision (20261212_2).

const raniwala = { company_name: 'Raniwala Jewellers' };
const other = { company_name: 'Acme Pvt Ltd' };

test('interview steps: Policies Communicated sits between Final Interview and Document Collection', () => {
  assert.equal(nextStageOf('Final Interview'), 'Policies Communicated');
  assert.equal(nextStageOf('Policies Communicated'), 'Document Collection');
  assert.equal(nextStageOf('Sent to Induction'), null);
  for (const st of ALL_STAGES) assert.ok(STAGE_TO_STATUS[st], `status for ${st}`);
  for (const st of RECRUITMENT_STAGES) assert.ok(STAGE_GUIDE[st]?.owner, `guide for ${st}`);
  assert.equal(STAGE_GUIDE['Final Interview'].owner, 'HR Manager');
});

test('every stage is allowed by the migration CHECK constraint', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/20261212_2_raniwala_recruitment_sop_dec.sql', import.meta.url), 'utf8');
  for (const st of ALL_STAGES) assert.ok(sql.includes(`'${st}'`), st);
});

test('LOI only after BGV is Verified', () => {
  assert.equal(canAdvance({ stage: 'Background Verification', bgv_status: 'In Progress' }, 'LOI & Police Verification').ok, false);
  assert.equal(canAdvance({ stage: 'Background Verification', bgv_status: 'Consent Pending' }, 'LOI & Police Verification').ok, false);
  assert.equal(canAdvance({ stage: 'Background Verification', bgv_status: 'Verified' }, 'LOI & Police Verification').ok, true);
  assert.equal(canAdvance({ stage: 'Final Interview', bgv_status: 'Not Started' }, 'Policies Communicated').ok, true);
});

test('MRF: five steps read from the requisition, its postings and candidates', () => {
  const none = mrfProgress({ status: 'Pending' }, [], []);
  assert.equal(none.doneCount, 0);
  assert.deepEqual(none.steps.map((s) => s.key), ['assigned', 'approved', 'received', 'posted', 'shortlisted']);

  const hc = { status: 'Approved', assigned_recruiter_id: 'r1', position_received_at: '2026-12-12T10:00:00Z' };
  const applied = mrfProgress(hc, [{ id: 'jp' }], [{ stage: 'Applied' }, { stage: 'Rejected' }]);
  assert.equal(applied.doneCount, 4);
  assert.equal(applied.complete, false);

  const full = mrfProgress(hc, [{ id: 'jp' }], [{ stage: 'Applied' }, { stage: 'PI Round' }]);
  assert.equal(full.complete, true);
});

test('recruitment mails keep hr@raniwalajewellers.com in CC for Raniwala only', () => {
  assert.equal(recruitmentMailCc(raniwala), 'hr@raniwalajewellers.com');
  assert.equal(recruitmentMailCc(other), '');
  assert.equal(candidateMailto('a@b.com', raniwala), 'mailto:a@b.com?cc=hr%40raniwalajewellers.com');
  assert.equal(candidateMailto('a@b.com', other), 'mailto:a@b.com');
  assert.equal(candidateMailto('', raniwala), '');
});

test('joining checklist: every item has a known SOP category, titles unique, all in the migration', () => {
  const cats = new Set(ONBOARDING_CATEGORIES.map((c) => c.name));
  const titles = RECRUITMENT_CHECKLIST_DEFAULTS.map((i) => i.title);
  assert.equal(new Set(titles).size, titles.length);
  for (const i of RECRUITMENT_CHECKLIST_DEFAULTS) assert.ok(cats.has(i.category), i.category);
  const sql = readFileSync(new URL('../../supabase/migrations/20261212_2_raniwala_recruitment_sop_dec.sql', import.meta.url), 'utf8');
  for (const t of titles) assert.ok(sql.includes(`'${t.replace(/'/g, "''")}'`), t);
});

test('due dates from the Date of Joining', () => {
  assert.equal(taskDueDate('IT Setup', '2026-12-15'), '2026-12-12');
  assert.equal(taskDueDate('Pre-Joining', '2027-01-01'), '2026-12-31');
  assert.equal(taskDueDate('Documents', '2026-12-15'), '2026-12-15');
  assert.equal(taskDueDate('Factory Visit', '2026-12-15'), null);
  assert.equal(taskDueDate('General', '2026-12-15'), null);
  assert.equal(taskDueDate('IT Setup', ''), null);
});

test('tasks group in SOP order, unknown categories last', () => {
  const groups = groupTasksBySop([
    { title: 'x', category: 'Factory Visit', sort_order: 910 },
    { title: 'y', category: 'General', sort_order: 0 },
    { title: 'b', category: 'IT Setup', sort_order: 120 },
    { title: 'a', category: 'IT Setup', sort_order: 110 },
    { title: 'c', category: 'Pre-Joining', sort_order: 410 },
  ]);
  assert.deepEqual(groups.map((g) => g.name), ['IT Setup', 'Pre-Joining', 'Factory Visit', 'General']);
  assert.deepEqual(groups[0].tasks.map((t) => t.title), ['a', 'b']);
  assert.equal(groups[2].meta.owner, 'Factory HR');
});
