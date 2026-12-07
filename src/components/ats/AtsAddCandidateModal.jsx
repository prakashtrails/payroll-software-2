import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Modal from '@/components/Modal';
import { MANUAL_SOURCES, RESUME_ACCEPT, RESUME_MAX_BYTES } from '@/services/hiringService';
import { atsQueue } from '@/lib/ats/screeningQueue';
import { enqueueUpload, setQueueCriteria } from '@/services/atsQueueTasks';
import { VERDICTS, hasCriteria } from '@/lib/ats/atsEngine';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BLANK = { name: '', email: '', phone: '', source: 'Direct', notes: '' };

/**
 * One candidate, added by hand: HR picks the role (whose job description and
 * screening criteria are already set), types the candidate's name, attaches
 * the resume, and sees the score against that role straight away. The
 * resume is stored with the candidate. Email and phone are optional: left
 * blank, they are read from the resume.
 */
export default function AtsAddCandidateModal({ show, onClose, tenantId, profileId, job, jobs, candidates, criteriaByJob, useAi, onSetCriteria, onOpenReport }) {
  const [form, setForm] = useState(BLANK);
  const [roleId, setRoleId] = useState('');
  const [file, setFile] = useState(null);
  const [errors, setErrors] = useState({});
  const [taskId, setTaskId] = useState(null);
  const [result, setResult] = useState(null);
  const fileInput = useRef(null);
  const snap = useSyncExternalStore(atsQueue.subscribe, atsQueue.snapshot);

  const reset = (keepRole) => {
    setForm(BLANK); setFile(null); setErrors({}); setTaskId(null); setResult(null);
    if (!keepRole) setRoleId(job?.id || '');
    if (fileInput.current) fileInput.current.value = '';
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (show) reset(false); }, [show]);

  // The task's outcome (score, verdict, the new candidate's id) arrives here.
  useEffect(() => atsQueue.onTaskDone(({ id, result: r, error }) => {
    if (id === taskId) setResult({ ...(r || {}), state: error ? 'error' : r?.state || 'done', note: error ? String(error.message || error) : r?.note || '' });
  }), [taskId]);

  const roleOptions = useMemo(() => jobs.filter((j) => j.status !== 'Closed' || j.id === job?.id), [jobs, job]);
  const role = jobs.find((j) => j.id === roleId) || null;
  const isSet = (id) => !!criteriaByJob[id] && hasCriteria(criteriaByJob[id]);
  const criteria = role && isSet(role.id) ? criteriaByJob[role.id] : null;
  const item = useMemo(() => {
    if (!taskId) return null;
    for (const lane of snap.lanes) for (const i of lane.items) if (i.id === taskId) return i;
    return null;
  }, [snap, taskId]);

  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setErrors((x) => ({ ...x, [k]: '' })); };

  const submit = () => {
    const e = {};
    if (!role) e.role = 'Choose the job role';
    if (form.name.trim().length < 2) e.name = 'Enter the candidate’s name';
    if (form.email.trim() && !EMAIL_RE.test(form.email.trim())) e.email = 'Not a valid email';
    const digits = form.phone.replace(/\D/g, '');
    if (form.phone.trim() && digits.length < 10) e.phone = 'Enter a 10-digit mobile number';
    if (!file) e.file = 'Attach the resume';
    else if (file.size > RESUME_MAX_BYTES) e.file = 'The file is larger than 5 MB';
    if (role && !criteria) e.role = 'Describe this role’s job description first, so the resume can be scored';
    setErrors(e);
    if (Object.keys(e).length) return;

    setQueueCriteria(role.id, criteria);
    const batch = enqueueUpload({
      tenantId, profileId, files: [file], source: form.source, useAi,
      roles: [{ job: role, existing: candidates.filter((c) => c.job_posting_id === role.id) }],
      details: [{ name: form.name, email: form.email, phone: digits, notes: form.notes }],
    });
    setTaskId(`${batch}:0:${role.id}`);
  };

  const working = taskId && !result;
  const s = result?.screening;
  const verdict = s ? VERDICTS[s.verdict] : null;
  const must = s?.result?.must || [];
  const missing = must.filter((m) => !m.matched).map((m) => m.label);

  return (
    <Modal show={show} onClose={onClose} title={taskId ? 'Candidate score' : 'Add candidate'} width="560px"
      footer={taskId ? (
        <>
          <button className="btn btn-outline" onClick={onClose}>{working ? 'Close — keep scoring in the background' : 'Close'}</button>
          {result && <button className="btn btn-outline" onClick={() => reset(true)}><i className="fas fa-plus" style={{ marginRight: 6 }} />Add another</button>}
          {result?.referral && <button className="btn btn-primary" onClick={() => onOpenReport(result.jobId, result.referral.id)}>View full report</button>}
        </>
      ) : (
        <>
          <button className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={submit}><i className="fas fa-ranking-star" style={{ marginRight: 6 }} />Add & score</button>
        </>
      )}
    >
      {!taskId ? (
        <>
          <div className="form-group">
            <label className="form-label">Job role *</label>
            <select className="form-select" value={roleId} onChange={(e) => { setRoleId(e.target.value); setErrors((x) => ({ ...x, role: '' })); }}>
              <option value="">Choose…</option>
              {roleOptions.map((j) => <option key={j.id} value={j.id}>{j.title}{j.department ? ` · ${j.department}` : ''}{isSet(j.id) ? '' : ' (job description not set)'}</option>)}
            </select>
            {errors.role && <div className="form-hint" style={{ color: 'var(--danger)' }}>{errors.role}</div>}
            {role && !criteria && onSetCriteria && (
              <button type="button" className="ats-link" style={{ marginTop: 4 }} onClick={() => onSetCriteria(role.id)}>Describe the job description for {role.title} →</button>
            )}
            {role && criteria && (
              <div className="form-hint">
                Scored against: {[
                  criteria.must_have?.length ? `${criteria.must_have.length} must-have skill${criteria.must_have.length === 1 ? '' : 's'}` : '',
                  criteria.nice_to_have?.length ? `${criteria.nice_to_have.length} nice-to-have` : '',
                  criteria.min_experience ? `${criteria.min_experience}+ yrs` : '',
                  criteria.role_title ? `title "${criteria.role_title}"` : '',
                ].filter(Boolean).join(' · ') || 'the role’s criteria'}
              </div>
            )}
          </div>
          <div className="form-group">
            <label className="form-label">Candidate name *</label>
            <input className="form-input" value={form.name} onChange={set('name')} maxLength={100} placeholder="e.g. Rahul Sharma" />
            {errors.name && <div className="form-hint" style={{ color: 'var(--danger)' }}>{errors.name}</div>}
          </div>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Email</label>
              <input className="form-input" type="email" value={form.email} onChange={set('email')} placeholder="Read from the resume if blank" />
              {errors.email && <div className="form-hint" style={{ color: 'var(--danger)' }}>{errors.email}</div>}
            </div>
            <div className="form-group">
              <label className="form-label">Phone</label>
              <input className="form-input" inputMode="tel" value={form.phone} onChange={set('phone')} placeholder="Read from the resume if blank" />
              {errors.phone && <div className="form-hint" style={{ color: 'var(--danger)' }}>{errors.phone}</div>}
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Resume * (PDF / Word, up to 5 MB)</label>
              <input ref={fileInput} className="form-input" type="file" accept={RESUME_ACCEPT}
                onChange={(e) => { setFile(e.target.files?.[0] || null); setErrors((x) => ({ ...x, file: '' })); }} />
              {errors.file && <div className="form-hint" style={{ color: 'var(--danger)' }}>{errors.file}</div>}
            </div>
            <div className="form-group" style={{ maxWidth: 170 }}>
              <label className="form-label">Source</label>
              <select className="form-select" value={form.source} onChange={set('source')}>
                {MANUAL_SOURCES.map((x) => <option key={x}>{x}</option>)}
              </select>
            </div>
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">Notes</label>
            <input className="form-input" value={form.notes} onChange={set('notes')} maxLength={500} placeholder="Optional" />
          </div>
          {useAi && <p className="ats-muted" style={{ fontSize: 12, marginBottom: 0 }}>The resume is also read by AI (switched on for your company).</p>}
        </>
      ) : !result ? (
        <div style={{ padding: '24px 0', textAlign: 'center' }}>
          <div className="spinner" style={{ margin: '0 auto 12px' }} />
          <div>{form.name.trim()} → {role?.title}</div>
          <div className="ats-muted" style={{ fontSize: 12 }}>{item?.note || 'Waiting…'}</div>
        </div>
      ) : result.state !== 'done' ? (
        <div className={`ats-alert ${result.state === 'error' ? 'danger' : ''}`}>
          {result.state === 'skipped' ? 'Not added: ' : 'Could not add the candidate: '}{result.note}
        </div>
      ) : (
        <>
          <div className="ats-report-head">
            {s?.score !== null && s?.score !== undefined && (
              <div style={{ fontSize: 40, fontWeight: 700, lineHeight: 1 }}>{s.score}<span className="ats-muted" style={{ fontSize: 14, fontWeight: 500 }}> / 100</span></div>
            )}
            <div>
              <div style={{ fontWeight: 600 }}>{result.referral?.candidate_name}</div>
              <div className="ats-muted" style={{ fontSize: 12 }}>for {role?.title}</div>
              {verdict && <span className={`badge ${verdict.badge}`} style={{ marginTop: 4 }} title={verdict.hint}>{verdict.label}</span>}
            </div>
          </div>
          {s?.score !== null && s?.score !== undefined && <div className={`ats-bar ${s.verdict}`} style={{ marginBottom: 12 }}><span style={{ width: `${s.score}%` }} /></div>}
          {!s && <div className="ats-alert">The candidate and resume were saved, but the score could not be saved. Open the full report and use Re-read.</div>}
          {must.length > 0 && (
            <div style={{ fontSize: 13 }}>
              Must-have skills found: <strong>{must.length - missing.length}/{must.length}</strong>
              {missing.length > 0 && <div className="ats-missing" style={{ maxWidth: 'none' }}>Missing: {missing.join(', ')}</div>}
            </div>
          )}
          {s?.result?.knockouts?.length > 0 && (
            <div className="ats-alert danger" style={{ marginTop: 10 }}>
              Fails a must-pass rule:<ul>{s.result.knockouts.map((k) => <li key={k}>{k}</li>)}</ul>
            </div>
          )}
          {result.note && <div className="ats-muted" style={{ fontSize: 11, marginTop: 10 }}>{result.note}</div>}
          <p className="ats-muted" style={{ fontSize: 12, marginBottom: 0 }}>The candidate now appears in this role&apos;s ranked list, highest score first.</p>
        </>
      )}
    </Modal>
  );
}
