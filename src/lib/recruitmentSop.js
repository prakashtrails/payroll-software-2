// Raniwala Recruitment SOP (Dec 2026 revision) as data: the MRF steps that
// lead to an RR number, the interview steps a candidate moves through, who
// owns each step, and the joining-formality checklist. Pure — no Supabase —
// so the rules are unit-tested (tests/unit/recruitment-sop.test.mjs) and the
// pages/services only read from here.

import { isRaniwalaTenant } from './helpers.js';

// ── Interview FMS: candidate stages ─────────────────────────────────────────
// Order matters: the pipeline's "Advance" button moves to the next one.
// 'Offer Sent' is kept between LOI and acceptance (the offer letter goes out
// there) even though the SOP folds it into step 8.
export const RECRUITMENT_STAGES = [
  'Applied', 'Shortlisted', 'PI Round', 'Technical Interview', 'Final Interview',
  'Policies Communicated', 'Document Collection', 'Background Verification',
  'LOI & Police Verification', 'Offer Sent', 'Offer Accepted', 'Sent to Induction',
];
export const TERMINAL_STAGES = ['Rejected', 'Withdrawn'];
export const ALL_STAGES = [...RECRUITMENT_STAGES, ...TERMINAL_STAGES];

export const STAGE_TO_STATUS = {
  Applied: 'Submitted',
  Shortlisted: 'Shortlisted',
  'PI Round': 'Under Review',
  'Technical Interview': 'Under Review',
  'Final Interview': 'Under Review',
  'Policies Communicated': 'Under Review',
  'Document Collection': 'Under Review',
  'Background Verification': 'Under Review',
  'LOI & Police Verification': 'Under Review',
  'Offer Sent': 'Under Review',
  'Offer Accepted': 'Under Review',
  'Sent to Induction': 'Hired',
  Rejected: 'Not Selected',
  Withdrawn: 'Not Selected',
};

/** What the SOP asks for while a candidate sits in each stage. */
export const STAGE_GUIDE = {
  Applied: { step: 'MRF step 5', owner: 'Recruiter', todo: ['Screen the CV and shortlist suitable candidates.'] },
  Shortlisted: { step: 'Before interview', owner: 'Recruiter', todo: ['Call the candidate and set up the PI round.'] },
  'PI Round': { step: 'Interview step 1', owner: 'Recruiter', todo: [
    'Preliminary interview over call.',
    'Collect the PIQ Form from the candidate (attach it on the interview).',
    'Share the PIQ Form with the concerned manager.',
  ] },
  'Technical Interview': { step: 'Interview step 2', owner: 'Recruiter', todo: [
    'Set up the interview with the department head / management.',
    'Collect written feedback from the manager and the HOD after selection.',
    'If manager, HR or management rejects, record the reason.',
  ] },
  'Final Interview': { step: 'Interview step 3', owner: 'HR Manager', todo: ['HR Manager takes the final round.'] },
  'Policies Communicated': { step: 'Interview step 4', owner: 'Recruiter', todo: ['Explain all important company policies to the candidate.'] },
  'Document Collection': { step: 'Interview step 5', owner: 'Recruiter', todo: [
    'Ask for all required documents through a confirmation mail.',
    'Verify the current salary and finish salary negotiation.',
  ] },
  'Background Verification': { step: 'Interview step 6', owner: 'Recruiter', todo: [
    'Verify with the previous employer.',
    'Currently employed: take the candidate\'s consent before calling the current employer.',
    'No consent: verify the last employer through official mail.',
    'BGV must be marked Verified before the LOI is shared.',
  ] },
  'LOI & Police Verification': { step: 'Interview step 7', owner: 'Recruiter', todo: [
    'Share the LOI (Letter of Intent) with the candidate.',
    'Ask the candidate to complete police verification using the LOI.',
  ] },
  'Offer Sent': { step: 'Interview step 8', owner: 'HR Manager', todo: ['Offer letter sent; wait for the candidate\'s acceptance mail.'] },
  'Offer Accepted': { step: 'Interview step 9', owner: 'Recruiter', todo: [
    'Acceptance received by email — send the candidate to the Induction FMS.',
    'Use "Convert to Employee": it creates the employee and starts onboarding.',
  ] },
  'Sent to Induction': { step: 'Joining formalities', owner: 'Recruiter', todo: ['Continue on the Onboarding page (steps 10–17).'] },
};

/**
 * Whether a candidate may move from their current stage to `nextStage`.
 * SOP step 6/7: the LOI is shared only after BGV succeeds.
 */
export function canAdvance(referral, nextStage) {
  if (!referral || !nextStage) return { ok: false, reason: '' };
  if (nextStage === 'LOI & Police Verification' && referral.bgv_status !== 'Verified') {
    return { ok: false, reason: 'Mark Background Verification as "Verified" before sharing the LOI.' };
  }
  return { ok: true, reason: '' };
}

export function nextStageOf(stage) {
  const i = RECRUITMENT_STAGES.indexOf(stage);
  return i >= 0 && i < RECRUITMENT_STAGES.length - 1 ? RECRUITMENT_STAGES[i + 1] : null;
}

// ── MRF – SCREENING FMS: requisition steps before the RR number ─────────────
export const MRF_STEPS = [
  { key: 'assigned', label: 'Work assignment', owner: 'HR Manager' },
  { key: 'approved', label: 'Management approval', owner: 'Recruiter' },
  { key: 'received', label: 'Position request received', owner: 'Recruiter' },
  { key: 'posted', label: 'Job posting', owner: 'Recruiter' },
  { key: 'shortlisted', label: 'CV shortlisting', owner: 'Recruiter' },
];

/**
 * Each MRF step with done true/false, read from the requisition, its job
 * postings (job_postings.headcount_request_id) and their candidates.
 */
export function mrfProgress(hc, postings = [], candidates = []) {
  const shortlistedIdx = RECRUITMENT_STAGES.indexOf('Shortlisted');
  const done = {
    assigned: !!hc?.assigned_recruiter_id,
    approved: hc?.status === 'Approved',
    received: !!hc?.position_received_at,
    posted: postings.length > 0,
    shortlisted: candidates.some((c) => RECRUITMENT_STAGES.indexOf(c.stage) >= shortlistedIdx),
  };
  const steps = MRF_STEPS.map((s) => ({ ...s, done: done[s.key] }));
  return { steps, doneCount: steps.filter((s) => s.done).length, complete: steps.every((s) => s.done) };
}

// ── Recruitment mail ────────────────────────────────────────────────────────
/** SOP: every official recruitment mail keeps HR in CC. */
export function recruitmentMailCc(tenant) {
  return isRaniwalaTenant(tenant) ? 'hr@raniwalajewellers.com' : '';
}

/** mailto: link for a candidate, with the tenant's recruitment CC. */
export function candidateMailto(email, tenant, subject = '') {
  if (!email) return '';
  const params = [];
  const cc = recruitmentMailCc(tenant);
  if (cc) params.push(`cc=${encodeURIComponent(cc)}`);
  if (subject) params.push(`subject=${encodeURIComponent(subject)}`);
  return `mailto:${email}${params.length ? `?${params.join('&')}` : ''}`;
}

// ── Joining formalities (steps 10–17) ───────────────────────────────────────
// Category order on the Onboarding page, and when each category's tasks are
// due relative to the Date of Joining (null = no due date).
export const ONBOARDING_CATEGORIES = [
  { name: 'IT Setup', step: 'Step 10', owner: 'Recruiter', dueOffset: -3 },
  { name: 'Admin Setup', step: 'Step 10', owner: 'Recruiter', dueOffset: -3 },
  { name: 'KRA', step: 'Steps 11–12', owner: 'Recruiter / HR Manager', dueOffset: -1 },
  { name: 'Pre-Joining', step: 'Step 13', owner: 'Recruiter', dueOffset: -1 },
  { name: 'Documents', step: 'Step 14', owner: 'Recruiter', dueOffset: 0 },
  { name: 'Induction', step: 'Step 15', owner: 'Recruiter', dueOffset: 0 },
  { name: 'Orientation', step: 'Step 16', owner: 'Recruiter', dueOffset: 0 },
  { name: 'Buddy', step: 'Step 16', owner: 'Recruiter', dueOffset: 0 },
  { name: 'Factory Visit', step: 'Step 17', owner: 'Factory HR', dueOffset: null },
];

/** The checklist library seeded for a tenant ("Add recruitment SOP defaults"). */
export const RECRUITMENT_CHECKLIST_DEFAULTS = [
  // Step 10 — at least 3–5 days before DOJ
  { title: 'Laptop/Desktop assigned', description: "IT allocates the joiner's laptop or desktop.", category: 'IT Setup', sort_order: 110 },
  { title: 'Company email created', description: 'Official email ID created for the new joiner.', category: 'IT Setup', sort_order: 120 },
  { title: 'Phone/extension provisioned', description: 'Mobile phone allocated, if applicable.', category: 'IT Setup', sort_order: 130 },
  { title: 'Required software installed', description: 'Required software installed and system access granted.', category: 'IT Setup', sort_order: 140 },
  { title: 'Desk/workstation assigned', description: 'Workstation/seating arrangement confirmed.', category: 'Admin Setup', sort_order: 210 },
  { title: 'Stationery kit issued', description: 'Stationery requirements fulfilled.', category: 'Admin Setup', sort_order: 220 },
  { title: 'Access card/biometric enrolled', description: 'Department-specific requirements set up, if any.', category: 'Admin Setup', sort_order: 230 },
  // Steps 11–12
  { title: 'KRAs requested from Hiring Manager/HOD', description: 'Recruiter asks the Hiring Manager/HOD for the KRAs and role expectations, and follows up.', category: 'KRA', sort_order: 310 },
  { title: 'KRAs received before joining', description: 'HR Manager makes sure the KRAs arrive before the DOJ; chases the department if late.', category: 'KRA', sort_order: 320 },
  // Step 13
  { title: 'Joining confirmation obtained', description: 'Joining confirmed with the candidate.', category: 'Pre-Joining', sort_order: 410 },
  { title: 'Documents collected and verified', description: 'All required documents collected and verified, as per the Pre-Joining Checklist.', category: 'Pre-Joining', sort_order: 420 },
  { title: 'Joining details shared with candidate', description: 'Reporting time, reporting manager and office location shared.', category: 'Pre-Joining', sort_order: 430 },
  { title: 'HR Manager updated on joining status', description: 'Joining status and onboarding readiness reported to the HR Manager.', category: 'Pre-Joining', sort_order: 440 },
  // Step 14 — on the DOJ
  { title: 'Joining Form signed', description: 'Joining Form signed and filed.', category: 'Documents', sort_order: 510 },
  { title: 'Offer Letter signed', description: 'Offer Letter signed and filed.', category: 'Documents', sort_order: 520 },
  { title: 'Appointment Letter signed', description: 'Appointment Letter signed and filed.', category: 'Documents', sort_order: 530 },
  { title: 'NDA signed', description: 'Non-Disclosure Agreement signed and filed.', category: 'Documents', sort_order: 540 },
  { title: 'PF Form submitted', description: 'PF Form completed, if applicable.', category: 'Documents', sort_order: 550 },
  { title: 'ESIC Form submitted', description: 'ESIC Form completed, if applicable.', category: 'Documents', sort_order: 560 },
  { title: 'Other declarations signed', description: 'Any other company-required declarations/forms signed.', category: 'Documents', sort_order: 570 },
  { title: 'Joining file verified', description: 'All signatures checked and the joining file complete before it goes to HR records.', category: 'Documents', sort_order: 580 },
  // Step 15
  { title: 'Induction PPT delivered', description: 'Company induction presentation walked through.', category: 'Induction', sort_order: 610 },
  { title: 'Company policies shared', description: 'Policies, code of conduct, org structure and culture covered.', category: 'Induction', sort_order: 620 },
  { title: 'Employee handbook shared', description: 'Employee Handbook and Policy Manual shared.', category: 'Induction', sort_order: 630 },
  { title: 'KRA handed over', description: 'Approved KRAs from the Hiring Manager/HOD handed over to the new joiner.', category: 'Induction', sort_order: 640 },
  { title: 'Employee queries addressed', description: 'Questions answered and guidance given.', category: 'Induction', sort_order: 650 },
  // Step 16
  { title: 'Office orientation done', description: 'Office orientation session conducted.', category: 'Orientation', sort_order: 710 },
  { title: 'Introduced to departments and key team members', description: 'New joiner introduced across departments.', category: 'Orientation', sort_order: 720 },
  { title: 'Reporting structure explained', description: 'Basic operating procedures and reporting structure explained.', category: 'Orientation', sort_order: 730 },
  { title: 'Buddy introduced', description: 'Buddy assigned to support the joiner for the first 15 days.', category: 'Buddy', sort_order: 810 },
  { title: 'First-week check-in completed', description: 'Buddy check-in during the first week of joining.', category: 'Buddy', sort_order: 820 },
  // Step 17 — Factory HR, applicable joiners
  { title: 'Factory visit scheduled', description: 'Factory HR schedules a factory walkthrough for applicable joiners.', category: 'Factory Visit', sort_order: 910 },
  { title: 'Production orientation completed', description: 'Manufacturing and production process, product journey and craftsmanship covered.', category: 'Factory Visit', sort_order: 920 },
  { title: 'Safety and quality briefing completed', description: 'Safety guidelines, compliance, quality standards and factory operations covered.', category: 'Factory Visit', sort_order: 930 },
];

/** YYYY-MM-DD shifted by `days`, or null. */
function shiftDate(iso, days) {
  if (!iso || days == null) return null;
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Due date for a checklist task from its category and the Date of Joining. */
export function taskDueDate(category, joinDate) {
  const cat = ONBOARDING_CATEGORIES.find((c) => c.name === category);
  return cat ? shiftDate(joinDate, cat.dueOffset) : null;
}

/** Tasks grouped by category in SOP order; unknown categories go last. */
export function groupTasksBySop(tasks = []) {
  const order = (name) => {
    const i = ONBOARDING_CATEGORIES.findIndex((c) => c.name === name);
    return i < 0 ? ONBOARDING_CATEGORIES.length : i;
  };
  const groups = new Map();
  [...tasks]
    .sort((a, b) => order(a.category) - order(b.category) || (a.sort_order || 0) - (b.sort_order || 0))
    .forEach((t) => {
      const name = t.category || 'General';
      if (!groups.has(name)) groups.set(name, { name, meta: ONBOARDING_CATEGORIES.find((c) => c.name === name) || null, tasks: [] });
      groups.get(name).tasks.push(t);
    });
  return [...groups.values()];
}
