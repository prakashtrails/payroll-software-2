import { supabase } from '@/lib/supabase';
import { readResume } from '@/lib/ats/resumeTextBrowser';
import { suggestCriteriaFromJob } from '@/lib/ats/atsEngine';
import { extractCandidateDetails, joiningPrefill } from '@/lib/ats/candidateDetails';
import { approvalStage, canApprove, criteriaWithKeywords, defaultJoiningDocs } from '@/lib/recruitmentFlow';
import { advanceReferralStage } from './hiringService';
import { getJobCriteria, saveJobCriteria, readForScreening } from './atsService';
import { createInvite, getInviteForCandidate, listDocumentTypes, JOINING_LINK_DAYS } from './joiningService';

// Recruitment flow, 16 Dec 2026 (20261216_1) — HR and HR Support portals:
//   resume → candidate details, JD keywords → screening criteria,
//   approve → joiner link (tied to the candidate in the database).

const RESUME_BUCKET = 'referral-resumes';

/**
 * Reads a resume in the browser (and with the company's AI reading, if on)
 * into the Add Candidate form's details. Never throws: an unreadable file
 * comes back with blank details and `error`.
 */
export async function readCandidateResume(fileOrBlob, { useAi = false } = {}) {
  try {
    const read = await readResume(fileOrBlob);
    const { parsed, aiWarning } = await readForScreening(read.text, { useAi });
    return {
      read, parsed, aiWarning,
      details: extractCandidateDetails(read.text, parsed),
      email: parsed.contacts?.emails?.[0] || '',
      phone: parsed.contacts?.phones?.[0] || '',
      readable: !!parsed.readable,
      error: null,
    };
  } catch (e) {
    return { read: null, parsed: null, aiWarning: '', details: null, email: '', phone: '', readable: false, error: String(e?.message || 'Could not read the file') };
  }
}

/** The same from a candidate's stored resume (a referral from the web or mobile app). */
export async function readStoredResume(path, opts) {
  const { data: blob, error } = await supabase.storage.from(RESUME_BUCKET).download(path);
  if (error || !blob) return { details: null, error: 'Could not download the resume' };
  return readCandidateResume(blob, opts);
}

// ── JD skill keywords ───────────────────────────────────────────────────

/** The job's must-have / good-to-have skills as the ATS scores them. */
export async function getJobKeywords(jobId) {
  const { data, error } = await getJobCriteria(jobId);
  return { must: data?.criteria?.must_have || [], nice: data?.criteria?.nice_to_have || [], saved: !!data, error };
}

/**
 * Saves the keywords HR typed on the job posting into the job's screening
 * criteria (what Resume Screening scores against). The first time, the rest
 * of the criteria (experience, education, location) is read from the job
 * description, as the Screening Criteria form would suggest.
 */
export async function saveJobKeywords(tenantId, job, { must = [], nice = [] }, profileId) {
  const { data, error } = await getJobCriteria(job.id);
  if (error) return { error };
  if (!data && !must.length && !nice.length) return { error: null };
  const base = data ? data.criteria : suggestCriteriaFromJob(job);
  return saveJobCriteria(tenantId, job.id, criteriaWithKeywords(base, { must, nice }), profileId);
}

// ── Approve → joiner link ───────────────────────────────────────────────

async function outletFor(job) {
  if (!job?.headcount_request_id) return null;
  const { data } = await supabase.from('headcount_requests').select('outlet_id').eq('id', job.headcount_request_id).maybeSingle();
  return data?.outlet_id || null;
}

/**
 * HR approves a candidate: a joiner link is made for them (the company's
 * required documents, the job's department and title, the candidate's
 * details pre-filled) and the candidate moves on to Document Collection.
 * The database saves the link on the candidate. Returns { data: invite,
 * reused } — reused when a live link already existed.
 */
export async function approveCandidate({ tenantId, profileId, referral, job, expectedJoinDate = null }) {
  const existing = await getInviteForCandidate(referral.id);
  if (existing.data) return { data: existing.data, reused: true, error: null };
  const check = canApprove({ ...referral, joining_invite_id: null });
  if (!check.ok) return { error: { message: check.reason } };

  const [{ data: docTypes, error: docErr }, outletId] = await Promise.all([listDocumentTypes(tenantId), outletFor(job)]);
  if (docErr) return { error: docErr };
  const phone = String(referral.candidate_phone || '').replace(/\D/g, '').slice(-10);
  const email = String(referral.candidate_email || '').trim().toLowerCase();
  const form = {
    full_name: referral.candidate_name,
    phone,
    email,
    department: job?.department || '',
    designation: job?.title || '',
    outlet_id: outletId,
    expected_join_date: expectedJoinDate || null,
    docs: defaultJoiningDocs(docTypes),
    valid_days: JOINING_LINK_DAYS,
  };
  const { data: invite, error } = await createInvite(tenantId, profileId, form, docTypes, {
    referral_id: referral.id,
    prefill: joiningPrefill(referral.candidate_details || {}, { email, phone }),
  });
  if (error) {
    // Two HR logins approving at once: the database keeps one live link per candidate.
    if (error.code === '23505') {
      const again = await getInviteForCandidate(referral.id);
      if (again.data) return { data: again.data, reused: true, error: null };
    }
    return { error };
  }
  const next = approvalStage(referral.stage);
  const { error: stageError } = next !== referral.stage ? await advanceReferralStage(referral.id, next) : { error: null };
  return { data: invite, reused: false, stage: next, stageError, error: null, noDocuments: !docTypes.length };
}
