import { atsQueue } from '@/lib/ats/screeningQueue';
import { readResume } from '@/lib/ats/resumeTextBrowser';
import { normalizeCriteria } from '@/lib/ats/atsEngine';
import { addCandidate, uploadResume, RESUME_MAX_BYTES } from '@/services/hiringService';
import { extractCandidateDetails, mergeDetails } from '@/lib/ats/candidateDetails';
import {
  getScreeningTexts, readForScreening, rescoreScreening, screenCandidate, screenFromText,
} from '@/services/atsService';

// The work the Resume Screening page hands to the background queue
// (src/lib/ats/screeningQueue.js): one lane per job role, so uploads and
// re-scoring for several roles run side by side and keep going while HR
// switches roles. Every task reads the role's criteria when it starts, so
// a criteria change made meanwhile is used by everything not yet started.

const criteriaByJob = new Map();

export function setQueueCriteria(jobId, criteria) {
  criteriaByJob.set(jobId, normalizeCriteria(criteria));
}

const criteriaFor = (jobId) => criteriaByJob.get(jobId) || normalizeCriteria(null);

const errText = (e) => (typeof e === 'string' ? e : e?.message || 'Something went wrong');

/**
 * Reads new/replaced resumes and re-scores out-of-date ones for one role.
 * items: [{ r: referral, need: 'read'|'score', screening }]
 */
export function enqueueSync({ tenantId, profileId, job, items, useAi = false }) {
  return atsQueue.enqueue(job.id, job.title, items.map(({ r, need, screening }) => ({
    id: `sync:${r.id}`,
    label: r.candidate_name,
    run: async (update) => {
      const crit = criteriaFor(job.id);
      let res;
      if (need === 'score' && screening) {
        update({ note: 'Re-scoring…' });
        const { data: texts } = await getScreeningTexts([r.id]);
        const text = texts.get(r.id);
        res = text
          ? await rescoreScreening(tenantId, r, profileId, text, screening, crit)
          : await screenCandidate(tenantId, r, profileId, crit, { useAi });
      } else {
        update({ note: useAi ? 'Reading (with AI)…' : 'Reading…' });
        res = await screenCandidate(tenantId, r, profileId, crit, { useAi });
      }
      if (res.error) throw new Error(errText(res.error));
      return { state: 'done', note: res.data?.score !== null && res.data?.score !== undefined ? `Score ${res.data.score}` : '', jobId: job.id, referralId: r.id, screening: res.data };
    },
  })));
}

const memo = (fn) => {
  let p = null;
  return () => {
    if (!p) p = fn().catch((e) => { p = null; throw e; });
    return p;
  };
};

const lastTen = (phone) => String(phone || '').replace(/\D/g, '').slice(-10);

/**
 * Many resumes for one or more roles at once. Each file is read (and, with
 * AI on, sent to the AI) once and uploaded once, then becomes a candidate
 * on every chosen role and is scored against each role's own criteria.
 * Someone already on a role with the same email or phone is skipped there.
 *
 * roles: [{ job, existing: referrals already on that job }]
 * details: optional, one per file: { name, email, phone, notes } typed by
 *   HR. What HR typed wins; what's blank is read from the resume.
 * Returns the batch id; the queue rows for it have ids starting `${batch}:`.
 */
export function enqueueUpload({ tenantId, profileId, files, roles, source, useAi = false, details = null }) {
  const batch = `up${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const many = roles.length > 1;
  const seen = new Map(roles.map(({ job, existing }) => [job.id, {
    emails: new Set(existing.map((r) => (r.candidate_email || '').toLowerCase()).filter(Boolean)),
    phones: new Set(existing.map((r) => lastTen(r.candidate_phone)).filter(Boolean)),
  }]));

  files.forEach((file, i) => {
    const read = memo(async () => {
      const r = await readResume(file);
      const { parsed, aiWarning } = await readForScreening(r.text, { useAi });
      return { read: r, parsed, aiWarning };
    });
    const upload = memo(async () => {
      const { path, error } = await uploadResume(tenantId, profileId, file);
      if (error || !path) throw new Error(`Could not upload the file: ${errText(error)}`);
      return path;
    });

    for (const { job } of roles) {
      atsQueue.enqueue(job.id, job.title, [{
        id: `${batch}:${i}:${job.id}`,
        label: many ? `${file.name} → ${job.title}` : file.name,
        run: async (update) => {
          if (file.size > RESUME_MAX_BYTES) throw new Error('Larger than 5 MB');
          update({ note: useAi ? 'Reading (with AI)…' : 'Reading…' });
          const { read: r, parsed, aiWarning } = await read();
          const d = details?.[i] || {};
          const email = String(d.email || '').trim().toLowerCase() || parsed.contacts?.emails?.[0] || '';
          const phone = lastTen(d.phone) || lastTen(parsed.contacts?.phones?.[0]);
          const name = String(d.name || '').trim() || parsed.name || nameFromFile(file.name) || 'Candidate';
          const s = seen.get(job.id);
          if ((email && s.emails.has(email)) || (phone && s.phones.has(phone))) {
            return { state: 'skipped', note: `${name} is already a candidate for ${job.title}` };
          }
          // Claimed before any await, so two copies of one resume in a batch can't both get in.
          if (email) s.emails.add(email);
          if (phone) s.phones.add(phone);
          try {
            update({ note: 'Adding…' });
            const path = await upload();
            const { data: referral, error } = await addCandidate(tenantId, profileId, {
              job_posting_id: job.id,
              candidate_name: name,
              candidate_email: email,
              candidate_phone: phone,
              source,
              notes: d.notes?.trim() || (details ? `Added by HR with resume ${file.name}` : `Added by bulk resume upload (${file.name})`),
              resume_file_path: path,
              // Name split, father's name, education… read from the resume (20261216_1); HR checks them in the Pipeline.
              candidate_details: mergeDetails(d.candidate_details || {}, extractCandidateDetails(r.text, parsed)),
            });
            if (error || !referral) throw new Error(errText(error) || 'Could not add the candidate');
            update({ note: 'Scoring…' });
            const { data: screening, error: scrErr } = await screenFromText(tenantId, referral, profileId, r, criteriaFor(job.id), { parsed, aiWarning });
            const missing = [!email && 'email', !phone && 'phone'].filter(Boolean);
            const score = screening?.score;
            return {
              state: 'done',
              note: [
                name,
                score !== null && score !== undefined ? `score ${score}` : '',
                missing.length ? `no ${missing.join(' or ')} on the resume` : '',
                scrErr ? 'added, but the screening could not be saved' : '',
                !parsed.readable ? 'no readable text (scanned?)' : '',
                aiWarning ? 'AI reading not available' : '',
              ].filter(Boolean).join(' — '),
              jobId: job.id,
              referral,
              screening,
            };
          } catch (e) {
            if (email) s.emails.delete(email);
            if (phone) s.phones.delete(phone);
            throw e;
          }
        },
      }]);
    }
  });
  return batch;
}

/** "Rahul_Sharma_Resume (1).pdf" → "Rahul Sharma" */
export function nameFromFile(fileName) {
  return String(fileName || '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/\(\d+\)/g, ' ')
    .replace(/\b(resume|résumé|cv|curriculum vitae|biodata|bio data|updated|latest|final|new|naukri|profile)\b/gi, ' ')
    .replace(/[_\-.\d]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/(^|\s)([a-z])/g, (_, p, c) => p + c.toUpperCase())
    .slice(0, 100);
}
