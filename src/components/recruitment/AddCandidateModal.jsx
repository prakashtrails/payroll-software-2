import { useEffect, useRef, useState } from 'react';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import CandidateDetailsFields from './CandidateDetailsFields';
import { addCandidate, MANUAL_SOURCES, RESUME_ACCEPT, RESUME_MAX_BYTES } from '@/services/hiringService';
import { readCandidateResume } from '@/services/recruitmentFlowService';
import { getJobCriteria, screenFromText } from '@/services/atsService';
import { composeName, mergeDetails, missingEssentials, DETAIL_KEYS } from '@/lib/ats/candidateDetails';
import { normalizeCriteria, VERDICTS } from '@/lib/ats/atsEngine';
import { JOB_PLATFORMS } from '@/lib/recruitmentFlow';

// Add Candidate, resume first (16 Dec 2026) — HR and HR Support, from the
// Recruitment Pipeline and Resume Screening. HR picks the job and attaches
// the resume; the resume is read in the browser and fills the candidate's
// essentials (name split into first / middle / surname, father's name,
// contact, DOB, address, education rows, current job). HR checks them and
// saves; the candidate is scored against the job's description and skill
// keywords straight away.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const blankDetails = () => ({ ...Object.fromEntries(DETAIL_KEYS.map((k) => [k, ''])), education: [] });
const lastTen = (p) => String(p || '').replace(/\D/g, '').slice(-10);

export default function AddCandidateModal({ show, onClose, tenantId, profileId, jobs = [], candidates = [], defaultJobId = '', useAi = false, onAdded }) {
  const [jobId, setJobId] = useState('');
  const [source, setSource] = useState('Direct');
  const [portal, setPortal] = useState('');
  const [file, setFile] = useState(null);
  const [reading, setReading] = useState(false);
  const [readNote, setReadNote] = useState(null); // { kind: 'ok'|'warn'|'error', text }
  const [resume, setResume] = useState(null); // { read, parsed, aiWarning } for scoring
  const [details, setDetails] = useState(blankDetails);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [filled, setFilled] = useState(() => new Set());
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const fileInput = useRef(null);
  const readSeq = useRef(0);

  useEffect(() => {
    if (!show) return;
    setJobId(defaultJobId || ''); setSource('Direct'); setPortal(''); setFile(null); setReading(false); setReadNote(null);
    setResume(null); setDetails(blankDetails()); setEmail(''); setPhone(''); setNotes(''); setFilled(new Set()); setErrors({});
    if (fileInput.current) fileInput.current.value = '';
  }, [show, defaultJobId]);

  const job = jobs.find((j) => j.id === jobId) || null;
  const portals = [...new Set([...(job?.posted_on || []), ...JOB_PLATFORMS])];

  const onFile = async (e) => {
    const f = e.target.files?.[0] || null;
    setErrors((x) => ({ ...x, file: '' }));
    setFile(f);
    setResume(null);
    setReadNote(null);
    if (!f) return;
    if (f.size > RESUME_MAX_BYTES) { setErrors((x) => ({ ...x, file: 'The file is larger than 5 MB' })); return; }
    const seq = ++readSeq.current;
    setReading(true);
    const res = await readCandidateResume(f, { useAi });
    if (seq !== readSeq.current) return; // a newer file was picked meanwhile
    setReading(false);
    if (res.error || !res.details) { setReadNote({ kind: 'error', text: `Could not read the resume (${res.error}). Fill the details by hand.` }); return; }
    setResume({ read: res.read, parsed: res.parsed, aiWarning: res.aiWarning });
    // What HR already typed wins; only blanks are filled, and those are tinted to check.
    const merged = mergeDetails(details, res.details);
    const got = new Set(DETAIL_KEYS.filter((k) => !String(details[k] || '').trim() && String(merged[k] || '').trim()));
    if (!(details.education || []).length && merged.education.length) got.add('education');
    setDetails(merged);
    if (!email.trim() && res.email) { setEmail(res.email); got.add('email'); }
    if (!phone.trim() && res.phone) { setPhone(res.phone); got.add('phone'); }
    setFilled(got);
    if (!res.readable) setReadNote({ kind: 'warn', text: 'No text could be read from this file (a scanned copy?). Fill the details by hand; the resume is still attached.' });
    else setReadNote({ kind: 'ok', text: `${got.size} field${got.size === 1 ? '' : 's'} filled from the resume — check the tinted ones.${res.aiWarning ? ` ${res.aiWarning}` : ''}` });
  };

  const onDetails = (next, key) => {
    setDetails(next);
    if (key) setFilled((s) => { if (!s.has(key)) return s; const n = new Set(s); n.delete(key); return n; });
  };

  const missing = missingEssentials(details, { email, phone });

  const save = async () => {
    const e = {};
    if (!job) e.job = 'Choose the job';
    if (!file) e.file = 'Attach the resume';
    else if (file.size > RESUME_MAX_BYTES) e.file = 'The file is larger than 5 MB';
    if (String(details.first_name || '').trim().length < 2) e.name = 'Enter the first name';
    if (email.trim() && !EMAIL_RE.test(email.trim())) e.email = 'Not a valid email';
    if (phone.trim() && lastTen(phone).length < 10) e.phone = 'Enter a 10-digit mobile number';
    if (!email.trim() && !phone.trim()) e.email = 'Enter an email or phone number';
    if (job && !e.email && !e.phone) {
      const em = email.trim().toLowerCase();
      const ph = lastTen(phone);
      const dup = candidates.find((c) => c.job_posting_id === job.id
        && ((em && (c.candidate_email || '').toLowerCase() === em) || (ph && lastTen(c.candidate_phone) === ph)));
      if (dup) e.email = `${dup.candidate_name} is already a candidate for ${job.title} with this email / phone`;
    }
    setErrors(e);
    if (Object.keys(e).length) return;

    setSaving(true);
    const { data: referral, error } = await addCandidate(tenantId, profileId, {
      job_posting_id: job.id,
      candidate_name: composeName(details),
      candidate_email: email,
      candidate_phone: lastTen(phone),
      source,
      notes: [source === 'Job Portal' && portal ? `Via ${portal}.` : '', notes.trim()].filter(Boolean).join(' '),
      candidate_details: details,
    }, file);
    if (error || !referral) {
      setSaving(false);
      return showToast(`Could not add the candidate: ${error?.message || 'unknown error'}`, 'error');
    }
    // ATS score against the job's criteria (its description + HR's skill keywords). With no
    // criteria yet the resume text is still saved, so it is scored the moment they are set.
    let screening = null;
    if (resume?.read) {
      const { data: crit } = await getJobCriteria(job.id);
      const res = await screenFromText(tenantId, referral, profileId, resume.read, normalizeCriteria(crit?.criteria), { parsed: resume.parsed, aiWarning: resume.aiWarning });
      screening = res.data || null;
    }
    setSaving(false);
    const verdict = screening ? VERDICTS[screening.verdict] : null;
    showToast(`${referral.candidate_name} added to ${job.title}${screening?.score !== null && screening?.score !== undefined ? ` — ATS score ${screening.score}/100 (${verdict?.label})` : ''}`, 'success');
    onAdded?.({ referral, screening, job });
  };

  return (
    <Modal show={show} onClose={onClose} title="Add Candidate" width="760px"
      footer={<>
        <button className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={save} disabled={saving || reading}>
          {saving ? 'Saving…' : <><i className="fas fa-user-plus" style={{ marginRight: 6 }} />Add & score</>}
        </button>
      </>}
    >
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Job *</label>
          <select className="form-select" value={jobId} onChange={(e) => { setJobId(e.target.value); setErrors((x) => ({ ...x, job: '' })); }}>
            <option value="">Choose…</option>
            {jobs.filter((j) => j.status !== 'Closed' || j.id === defaultJobId).map((j) => <option key={j.id} value={j.id}>{j.title}{j.department ? ` · ${j.department}` : ''}</option>)}
          </select>
          {errors.job && <div className="form-hint" style={{ color: 'var(--danger)' }}>{errors.job}</div>}
          {jobs.length === 0 && <div className="form-hint">Create a job posting first (Recruitment → Job Postings).</div>}
        </div>
        <div className="form-group" style={{ maxWidth: 170 }}>
          <label className="form-label">Source</label>
          <select className="form-select" value={source} onChange={(e) => setSource(e.target.value)}>
            {MANUAL_SOURCES.map((x) => <option key={x}>{x}</option>)}
          </select>
        </div>
        {source === 'Job Portal' && (
          <div className="form-group" style={{ maxWidth: 170 }}>
            <label className="form-label">Which portal</label>
            <select className="form-select" value={portal} onChange={(e) => setPortal(e.target.value)}>
              <option value="">—</option>
              {portals.map((p) => <option key={p}>{p}</option>)}
            </select>
          </div>
        )}
      </div>

      <div className="form-group">
        <label className="form-label">Resume * (PDF / Word, up to 5 MB) — the details below fill from it</label>
        <input ref={fileInput} className="form-input" type="file" accept={RESUME_ACCEPT} onChange={onFile} />
        {errors.file && <div className="form-hint" style={{ color: 'var(--danger)' }}>{errors.file}</div>}
        {reading && <div className="form-hint"><span className="spinner" style={{ width: 12, height: 12, borderWidth: 2, display: 'inline-block', verticalAlign: 'middle', marginRight: 6 }} />Reading the resume{useAi ? ' (with AI)' : ''}…</div>}
        {readNote && <div className="form-hint" style={{ color: readNote.kind === 'error' ? 'var(--danger)' : readNote.kind === 'warn' ? 'var(--warning)' : 'var(--success)' }}>{readNote.text}</div>}
      </div>

      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Email</label>
          <input className="form-input" type="email" value={email} style={filled.has('email') ? { background: 'var(--primary-light)' } : undefined}
            onChange={(e) => { setEmail(e.target.value); setErrors((x) => ({ ...x, email: '' })); setFilled((s) => { const n = new Set(s); n.delete('email'); return n; }); }} />
          {errors.email && <div className="form-hint" style={{ color: 'var(--danger)' }}>{errors.email}</div>}
        </div>
        <div className="form-group">
          <label className="form-label">Phone</label>
          <input className="form-input" inputMode="tel" value={phone} style={filled.has('phone') ? { background: 'var(--primary-light)' } : undefined}
            onChange={(e) => { setPhone(e.target.value); setErrors((x) => ({ ...x, phone: '' })); setFilled((s) => { const n = new Set(s); n.delete('phone'); return n; }); }} />
          {errors.phone && <div className="form-hint" style={{ color: 'var(--danger)' }}>{errors.phone}</div>}
        </div>
      </div>

      <CandidateDetailsFields value={details} onChange={onDetails} filled={filled} />
      {errors.name && <div className="form-hint" style={{ color: 'var(--danger)', marginTop: -6 }}>{errors.name}</div>}

      <div className="form-group" style={{ marginBottom: 0 }}>
        <label className="form-label">Notes</label>
        <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Agency name, referred by, anything else" />
      </div>
      {file && missing.length > 0 && (
        <div className="form-hint" style={{ color: 'var(--warning)', marginTop: 8 }}>Still missing: {missing.join(', ')}. You can add the candidate now and fill these later.</div>
      )}
    </Modal>
  );
}
