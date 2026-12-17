import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanPlatforms, jobShareText, criteriaWithKeywords, hrOrder, moveRank,
  approvalStage, canApprove, defaultJoiningDocs, APPROVED_STAGE,
} from '../../src/lib/recruitmentFlow.js';
import { scoreResume, suggestCriteriaFromJob } from '../../src/lib/ats/atsEngine.js';

// Recruitment flow, 16 Dec 2026 (20261216_1).

test('posted-on platforms: known ones in order, others kept, duplicates dropped', () => {
  assert.deepEqual(cleanPlatforms(['whatsapp', 'Naukri', ' Naukri ', 'Local Agency', '']), ['Naukri', 'WhatsApp', 'Local Agency']);
  assert.deepEqual(cleanPlatforms(['Indeed', 'Naukri']), ['Naukri', 'Indeed']);
});

test('share text carries the JD, the skill keywords and the apply link', () => {
  const t = jobShareText(
    { title: 'Accountant', location: 'Jaipur', employment_type: 'Full-time', experience_required: '2-4 years', openings: 2, description: 'Handle books.', requirements: 'B.Com', responsibilities: '' },
    { company: 'Raniwala Jewellers', keywords: ['Tally', 'GST', 'tally'], applyUrl: 'https://crewcore.in/careers/raniwala' },
  );
  assert.match(t, /^Accountant — Raniwala Jewellers\nJaipur · Full-time · Experience: 2-4 years · 2 openings\n\nHandle books\./);
  assert.match(t, /Requirements:\nB\.Com/);
  assert.match(t, /Key skills: Tally, GST\n/);
  assert.match(t, /Apply: https:\/\/crewcore\.in\/careers\/raniwala$/);
  assert.doesNotMatch(t, /\n\n\n/);
});

test("HR's keywords replace the skill lists; the rest of the criteria stays; they score", () => {
  const job = { title: 'Accountant', description: 'Accounts work', requirements: 'Tally, 2+ years experience', experience_required: '2-4 years' };
  const base = suggestCriteriaFromJob(job);
  const c = criteriaWithKeywords(base, { must: ['Tally', 'GST returns', 'Hallmarking'], nice: ['Excel', 'gst returns'] });
  assert.deepEqual(c.must_have, ['Tally', 'GST returns', 'Hallmarking']);
  assert.deepEqual(c.nice_to_have, ['Excel']); // also a must-have: counted once
  assert.equal(c.min_experience, base.min_experience);

  // A keyword HR added counts in the score.
  const resume = 'Rahul Sharma\nAccountant with 3 years experience in Tally and GST returns.\nB.Com 2020\n'.repeat(3);
  const without = scoreResume(resume, criteriaWithKeywords(base, { must: ['Tally', 'GST returns', 'Hallmarking'] }));
  const withHall = scoreResume(`${resume}\nHallmarking (BIS) of gold jewellery.`, criteriaWithKeywords(base, { must: ['Tally', 'GST returns', 'Hallmarking'] }));
  assert.ok(withHall.score > without.score);
  assert.equal(withHall.must.find((m) => m.label === 'Hallmarking').matched, true);
});

test("HR's order: ranked first by hr_rank, the rest after in the order given (ATS order)", () => {
  const rows = [{ id: 'a', hr_rank: null }, { id: 'b', hr_rank: 2 }, { id: 'c', hr_rank: 1 }, { id: 'd' }];
  assert.deepEqual(hrOrder(rows).map((r) => r.id), ['c', 'b', 'a', 'd']);
});

test('moving a candidate ranks everyone and returns only the changed ranks', () => {
  const ats = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
  // First move: HR puts the 4th-best ATS candidate at the top.
  assert.deepEqual(moveRank(ats, 'd', { to: 1 }), [
    { id: 'd', hr_rank: 1 }, { id: 'a', hr_rank: 2 }, { id: 'b', hr_rank: 3 }, { id: 'c', hr_rank: 4 }, { id: 'e', hr_rank: 5 },
  ]);
  const ranked = [{ id: 'd', hr_rank: 1 }, { id: 'a', hr_rank: 2 }, { id: 'b', hr_rank: 3 }, { id: 'c', hr_rank: 4 }, { id: 'e', hr_rank: 5 }];
  assert.deepEqual(moveRank(ranked, 'b', { by: -1 }), [{ id: 'b', hr_rank: 2 }, { id: 'a', hr_rank: 3 }]);
  assert.deepEqual(moveRank(ranked, 'd', { by: -1 }), []); // already top
  assert.deepEqual(moveRank(ranked, 'e', { by: 1 }), []); // already last
  assert.deepEqual(moveRank(ranked, 'x', { by: 1 }), []);
});

test('approve moves forward to Document Collection, never backwards', () => {
  assert.equal(approvalStage('Applied'), APPROVED_STAGE);
  assert.equal(approvalStage('Final Interview'), APPROVED_STAGE);
  assert.equal(approvalStage('Document Collection'), 'Document Collection');
  assert.equal(approvalStage('Offer Accepted'), 'Offer Accepted');
});

test('who can be approved', () => {
  assert.equal(canApprove({ stage: 'Applied', candidate_name: 'Rahul' }).ok, true);
  assert.equal(canApprove({ stage: 'Rejected', candidate_name: 'Rahul' }).ok, false);
  assert.equal(canApprove({ stage: 'Applied', candidate_name: 'Rahul', joining_invite_id: 'x' }).reason, 'Joiner link already sent');
  assert.equal(canApprove(null).ok, false);
});

test('joiner link documents: the required-by-default ones, else the whole list', () => {
  const types = [{ id: '1', required_default: true }, { id: '2', required_default: false }];
  assert.deepEqual(defaultJoiningDocs(types), { 1: { ask: true, required: true } });
  assert.deepEqual(defaultJoiningDocs([{ id: '2', required_default: false }]), { 2: { ask: true, required: false } });
  assert.deepEqual(defaultJoiningDocs([]), {});
});
