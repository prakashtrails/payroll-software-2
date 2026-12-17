// Recruitment flow rules (16 Dec 2026, Raniwala): a job is posted on CrewCore
// and on outside platforms; candidates come in by referral (web / mobile) or
// are added by HR with their resume; the ATS scores them against the job's
// description plus HR's own skill keywords; HR ranks them in her own order,
// approves or rejects, and an approved candidate gets a joiner link.
// Pure — no Supabase — so it is unit-tested (tests/unit/recruitment-flow.test.mjs).

import { RECRUITMENT_STAGES, TERMINAL_STAGES } from './recruitmentSop.js';
import { normalizeCriteria } from './ats/atsEngine.js';

/** Where else a job can be posted (job_postings.posted_on). */
export const JOB_PLATFORMS = [
  'Naukri', 'Indeed', 'LinkedIn', 'WorkIndia', 'Apna', 'Shine', 'Foundit',
  'Facebook', 'Instagram', 'WhatsApp', 'Newspaper', 'Consultancy',
];

const uniq = (list) => {
  const seen = new Set();
  return (list || []).map((s) => String(s ?? '').trim()).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
};

/** Cleans a posted_on list: known platforms first in their order, any other names kept after. */
export function cleanPlatforms(list) {
  const u = uniq(list).map((p) => p.slice(0, 40));
  const known = JOB_PLATFORMS.filter((p) => u.some((x) => x.toLowerCase() === p.toLowerCase()));
  const other = u.filter((x) => !JOB_PLATFORMS.some((p) => p.toLowerCase() === x.toLowerCase()));
  return [...known, ...other].slice(0, 20);
}

/**
 * The job as plain text, ready to paste on Naukri / LinkedIn / WhatsApp,
 * with the skill keywords and the company's careers link to apply.
 */
export function jobShareText(job, { company = '', keywords = [], applyUrl = '' } = {}) {
  const lines = [
    `${job?.title || 'Job opening'}${company ? ` — ${company}` : ''}`,
    [job?.location, job?.employment_type, job?.experience_required ? `Experience: ${job.experience_required}` : '', job?.openings > 1 ? `${job.openings} openings` : '']
      .filter(Boolean).join(' · '),
    '',
    String(job?.description || '').trim(),
  ];
  if (String(job?.responsibilities || '').trim()) lines.push('', 'Responsibilities:', job.responsibilities.trim());
  if (String(job?.requirements || '').trim()) lines.push('', 'Requirements:', job.requirements.trim());
  const kw = uniq(keywords);
  if (kw.length) lines.push('', `Key skills: ${kw.join(', ')}`);
  if (applyUrl) lines.push('', `Apply: ${applyUrl}`);
  return lines.filter((l, i, all) => !(l === '' && (i === 0 || all[i - 1] === ''))).join('\n').trim();
}

/**
 * Screening criteria with HR's skill keywords from the job posting form.
 * `base` is the job's saved criteria, or (first time) the criteria read from
 * the job description; the keyword lists HR typed replace its must-have and
 * good-to-have skills (the form shows them, so what HR sees is what scores).
 * A skill in both lists counts as a must-have only.
 */
export function criteriaWithKeywords(base, { must = [], nice = [] } = {}) {
  const c = normalizeCriteria(base);
  const mustList = uniq(must);
  const mustKeys = new Set(mustList.map((s) => s.toLowerCase()));
  return normalizeCriteria({
    ...c,
    must_have: mustList,
    nice_to_have: uniq(nice).filter((s) => !mustKeys.has(s.toLowerCase())),
  });
}

// ── HR's own ranking (referrals.hr_rank) ────────────────────────────────

/**
 * Candidates in HR's order: ranked ones by hr_rank, then everyone HR has not
 * placed yet in the order given (the ATS score order), so a new candidate
 * shows below the ones she already ranked.
 */
export function hrOrder(rows, getRank = (row) => row.hr_rank) {
  const ranked = rows.filter((x) => Number.isFinite(getRank(x)) && getRank(x) > 0)
    .sort((a, b) => getRank(a) - getRank(b));
  const unranked = rows.filter((x) => !(Number.isFinite(getRank(x)) && getRank(x) > 0));
  return [...ranked, ...unranked];
}

/**
 * Moves one candidate up (-1) / down (+1), or to a position (1-based, with
 * `to`), in the given order and returns the new ranks to save:
 * [{ id, hr_rank }] for every row whose rank changed. Everyone in the list
 * gets a rank, so the order is fixed from then on.
 */
export function moveRank(ordered, id, { by = 0, to = null } = {}, getId = (row) => row.id, getRank = (row) => row.hr_rank) {
  const ids = ordered.map(getId);
  const from = ids.indexOf(id);
  if (from < 0) return [];
  let dest = to !== null && to !== undefined ? Number(to) - 1 : from + by;
  dest = Math.max(0, Math.min(ids.length - 1, Number.isFinite(dest) ? dest : from));
  const next = [...ids];
  next.splice(from, 1);
  next.splice(dest, 0, id);
  const before = new Map(ordered.map((row) => [getId(row), getRank(row)]));
  return next.map((rid, i) => ({ id: rid, hr_rank: i + 1 })).filter((u) => before.get(u.id) !== u.hr_rank);
}

// ── Approve → joiner link ───────────────────────────────────────────────

/** The stage an approved candidate moves to: Document Collection (the joiner link collects them), never backwards. */
export const APPROVED_STAGE = 'Document Collection';

export function approvalStage(stage) {
  const at = RECRUITMENT_STAGES.indexOf(stage);
  const target = RECRUITMENT_STAGES.indexOf(APPROVED_STAGE);
  return at >= target ? stage : APPROVED_STAGE;
}

/** Can HR approve this candidate (and send the joiner link)? */
export function canApprove(referral) {
  if (!referral) return { ok: false, reason: '' };
  if (TERMINAL_STAGES.includes(referral.stage)) return { ok: false, reason: `Candidate is ${String(referral.stage).toLowerCase()}` };
  if (referral.joining_invite_id) return { ok: false, reason: 'Joiner link already sent' };
  if (String(referral.candidate_name || '').trim().length < 2) return { ok: false, reason: 'Enter the candidate name first' };
  return { ok: true, reason: '' };
}

/** The documents a new joiner link asks for: the company's list items marked "required by default". */
export function defaultJoiningDocs(docTypes = []) {
  const picked = docTypes.filter((d) => d.required_default);
  return Object.fromEntries((picked.length ? picked : docTypes).map((d) => [d.id, { ask: true, required: !!d.required_default }]));
}
