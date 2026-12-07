import { supabase } from '@/lib/supabase';
import {
  analyzeResume, scoreResume, criteriaHash, normalizeCriteria, cleanText, applyAiReading, sanitizeAiReading, ATS_ENGINE_VERSION,
} from '@/lib/ats/atsEngine';
import { readResume } from '@/lib/ats/resumeTextBrowser';

// Resume Screening (ATS) — 20261128_7_ats_resume_screening.sql.
// Reading + scoring run here in the browser; the tables only store results.
// Optional AI reading (ats_ai, 20261205_2, off unless switched on per
// company): the resume text goes to the ats-ai-read edge function, and what
// it returns is saved inside `parsed.ai` — no extra table.

const RESUME_BUCKET = 'referral-resumes';
// Everything but the resume text, which is only fetched when it is needed.
const SCREENING_COLS = 'id, referral_id, job_posting_id, resume_path, file_kind, status, error, parsed, score, verdict, result, criteria_hash, engine_version, screened_at';

export async function getJobCriteria(jobPostingId) {
  const { data, error } = await supabase.from('ats_job_criteria').select('criteria, updated_at').eq('job_posting_id', jobPostingId).maybeSingle();
  return { data: data ? { ...data, criteria: normalizeCriteria(data.criteria) } : null, error };
}

export async function saveJobCriteria(tenantId, jobPostingId, criteria, profileId) {
  const { error } = await supabase.from('ats_job_criteria').upsert({
    job_posting_id: jobPostingId, tenant_id: tenantId, criteria: normalizeCriteria(criteria), updated_by: profileId,
  }, { onConflict: 'job_posting_id' });
  return { error };
}

/** Every role's saved criteria — for "fit for other roles" in the report. */
export async function listAllJobCriteria(tenantId) {
  const { data, error } = await supabase.from('ats_job_criteria').select('job_posting_id, criteria').eq('tenant_id', tenantId);
  return { data: (data || []).map((r) => ({ job_posting_id: r.job_posting_id, criteria: normalizeCriteria(r.criteria) })), error };
}

async function invokeAi(body) {
  const { data, error } = await supabase.functions.invoke('ats-ai-read', { body });
  if (!error) return { data, error: null };
  let msg = error.message;
  try { msg = (await error.context?.json())?.error || msg; } catch { /* keep the generic message */ }
  return { data: null, error: msg };
}

/** AI reading of a resume's text → sanitized fields, or { error } (never throws). */
export async function aiReadResume(text) {
  const t = cleanText(text);
  if (t.replace(/[^A-Za-z]/g, '').length < 80) return { data: null, error: 'Not enough text for the AI to read' };
  const { data, error } = await invokeAi({ kind: 'resume', text: t.slice(0, 30000) });
  return error ? { data: null, error } : { data: sanitizeAiReading(data?.resume), error: null };
}

/** AI reading of a job description → criteria fields, or { error }. */
export async function aiReadJob(text, title) {
  const { data, error } = await invokeAi({ kind: 'job', text: cleanText(text).slice(0, 20000), title: title || '' });
  return error ? { data: null, error } : { data: data?.job || null, error: null };
}

export async function listScreenings(jobPostingId) {
  const { data, error } = await supabase.from('ats_screenings').select(SCREENING_COLS).eq('job_posting_id', jobPostingId);
  return { data: data || [], error };
}

/** Score + verdict per candidate for the whole company — the Pipeline's ATS column. Empty (not an error) if the feature isn't set up. */
export async function listScreeningScores(tenantId) {
  const { data, error } = await supabase.from('ats_screenings').select('referral_id, score, verdict').eq('tenant_id', tenantId);
  return { data: error ? [] : data || [], error };
}

export async function getScreeningTexts(referralIds) {
  const out = new Map();
  for (let i = 0; i < referralIds.length; i += 40) {
    const { data, error } = await supabase.from('ats_screenings').select('referral_id, resume_text').in('referral_id', referralIds.slice(i, i + 40));
    if (error) return { data: out, error };
    (data || []).forEach((r) => out.set(r.referral_id, r.resume_text || ''));
  }
  return { data: out, error: null };
}

async function upsertScreening(row) {
  const { data, error } = await supabase.from('ats_screenings').upsert(row, { onConflict: 'referral_id' }).select(SCREENING_COLS).single();
  return { data, error };
}

/** Compact result for storage — the parsed resume is saved separately, so it isn't repeated. */
function resultPayload(r) {
  return {
    must: r.must, nice: r.nice, components: r.components, knockouts: r.knockouts, flags: r.flags, location: r.location || null,
  };
}

function scoredRow(tenantId, referral, profileId, { text, kind, warning, parsed, criteria }) {
  const r = scoreResume(text, criteria, { parsed });
  const warnings = (Array.isArray(warning) ? warning : [warning]).filter(Boolean);
  if (warnings.length) r.flags = [...warnings, ...r.flags];
  return {
    tenant_id: tenantId,
    referral_id: referral.id,
    resume_path: referral.resume_file_path || '',
    file_kind: kind || '',
    status: parsed.readable ? 'ok' : 'unreadable',
    error: '',
    resume_text: cleanText(text).slice(0, 60000),
    parsed,
    score: r.score,
    verdict: r.verdict,
    result: resultPayload(r),
    criteria_hash: criteriaHash(criteria),
    engine_version: ATS_ENGINE_VERSION,
    screened_by: profileId,
  };
}

/**
 * What the screener knows about a resume: the rules' reading, plus the AI's
 * when `useAi` (or an AI reading already in hand). An AI failure never
 * stops the screening — it becomes a note on the report.
 */
export async function readForScreening(text, { useAi = false, ai = undefined } = {}) {
  let parsed = analyzeResume(text);
  let aiWarning = '';
  let reading = ai;
  if (reading === undefined && useAi && parsed.readable) {
    const res = await aiReadResume(text);
    reading = res.data;
    if (res.error) aiWarning = `AI reading not available (${res.error}) — scored by the resume rules only.`;
  }
  if (reading) parsed = applyAiReading(parsed, reading);
  return { parsed, aiWarning };
}

/** Reads a resume that is already in hand (bulk upload) and saves its screening. */
export async function screenFromText(tenantId, referral, profileId, { text, kind, warning }, criteria, { useAi = false, parsed: given = null, aiWarning: givenWarning = '' } = {}) {
  const { parsed, aiWarning } = given ? { parsed: given, aiWarning: givenWarning } : await readForScreening(text, { useAi });
  return upsertScreening(scoredRow(tenantId, referral, profileId, { text, kind, warning: [warning, aiWarning], parsed, criteria }));
}

/** Downloads the candidate's stored resume, reads it, scores it and saves the screening. */
export async function screenCandidate(tenantId, referral, profileId, criteria, { useAi = false } = {}) {
  const { data: blob, error: dlErr } = await supabase.storage.from(RESUME_BUCKET).download(referral.resume_file_path);
  if (dlErr || !blob) {
    return upsertScreening({
      tenant_id: tenantId, referral_id: referral.id, resume_path: referral.resume_file_path || '', status: 'error',
      error: 'Could not download the resume', verdict: 'unreadable', score: null, criteria_hash: criteriaHash(criteria),
      engine_version: ATS_ENGINE_VERSION, screened_by: profileId, parsed: {}, result: {}, resume_text: '',
    });
  }
  let read;
  try {
    read = await readResume(blob);
  } catch (e) {
    return upsertScreening({
      tenant_id: tenantId, referral_id: referral.id, resume_path: referral.resume_file_path || '', status: 'error',
      error: String(e?.message || 'Could not read the file').slice(0, 200), verdict: 'unreadable', score: null,
      criteria_hash: criteriaHash(criteria), engine_version: ATS_ENGINE_VERSION, screened_by: profileId, parsed: {}, result: {}, resume_text: '',
    });
  }
  return screenFromText(tenantId, referral, profileId, read, criteria, { useAi });
}

/** New criteria (or a newer engine): re-score from the saved text, no download needed. */
export async function rescoreScreening(tenantId, referral, profileId, text, screening, criteria) {
  if (screening.status === 'error') return { data: screening, error: null };
  // An AI reading already paid for is kept when the engine re-reads the text.
  const parsed = screening.engine_version === ATS_ENGINE_VERSION && screening.parsed?.engine_version === ATS_ENGINE_VERSION
    ? screening.parsed
    : applyAiReading(analyzeResume(text), screening.parsed?.ai || null);
  const warning = screening.file_kind === 'doc' ? 'Old Word (.doc) file — some text may be missing. Ask for a PDF or .docx if the score looks wrong.' : '';
  return upsertScreening(scoredRow(tenantId, referral, profileId, { text, kind: screening.file_kind, warning, parsed, criteria }));
}

/** Does this saved screening need work? 'read' = (re)download the file, 'score' = re-score from text, null = up to date. */
export function screeningNeeds(referral, screening, criteria) {
  if (!referral.resume_file_path) return null;
  if (!screening || screening.resume_path !== referral.resume_file_path) return 'read';
  if (screening.status === 'error') return null; // HR re-tries by hand from the report
  if (screening.engine_version !== ATS_ENGINE_VERSION || screening.criteria_hash !== criteriaHash(criteria)) return 'score';
  return null;
}

/** Attaches a resume to a candidate who has none (or replaces it). */
export async function attachResume(referralId, path) {
  const { error } = await supabase.from('referrals').update({ resume_file_path: path }).eq('id', referralId);
  return { error };
}
