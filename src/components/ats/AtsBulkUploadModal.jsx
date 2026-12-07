import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Modal from '@/components/Modal';
import { MANUAL_SOURCES, RESUME_ACCEPT, RESUME_MAX_BYTES } from '@/services/hiringService';
import { atsQueue } from '@/lib/ats/screeningQueue';
import { enqueueUpload, setQueueCriteria } from '@/services/atsQueueTasks';

const MAX_FILES = 100;
const ICON = { waiting: 'fa-clock', working: 'fa-spinner fa-spin', done: 'fa-circle-check', skipped: 'fa-forward', error: 'fa-circle-xmark' };

/**
 * Many resumes at once (a Naukri download, an agency's batch, walk-ins), for
 * one role or several: each resume becomes a candidate on every chosen role,
 * with name / email / phone read from the resume, and is scored against each
 * role's own criteria. The work runs in the background queue — HR can close
 * this window, switch roles, or start another upload for another role.
 */
export default function AtsBulkUploadModal({ show, onClose, tenantId, profileId, job, jobs, candidates, criteriaByJob, useAi }) {
  const [files, setFiles] = useState([]);
  const [source, setSource] = useState('Job Portal');
  const [roleIds, setRoleIds] = useState([]);
  const [batch, setBatch] = useState(null);
  const snap = useSyncExternalStore(atsQueue.subscribe, atsQueue.snapshot);

  useEffect(() => {
    if (show) { setFiles([]); setBatch(null); lastRows.current = []; setRoleIds(job ? [job.id] : []); }
  }, [show, job]);

  const roleOptions = useMemo(() => jobs.filter((j) => j.status !== 'Closed' || j.id === job?.id), [jobs, job]);
  const toggleRole = (id) => setRoleIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  const pick = (list) => setFiles([...(list || [])].slice(0, MAX_FILES));
  const tooBig = files.filter((f) => f.size > RESUME_MAX_BYTES).length;

  const start = () => {
    const roles = roleIds.map((id) => jobs.find((j) => j.id === id)).filter(Boolean).map((j) => {
      setQueueCriteria(j.id, criteriaByJob[j.id]);
      return { job: j, existing: candidates.filter((c) => c.job_posting_id === j.id) };
    });
    if (!roles.length || !files.length) return;
    setBatch(enqueueUpload({ tenantId, profileId, files, roles, source, useAi }));
  };

  // The queue forgets a finished role after a few seconds; this window keeps its last view of the batch.
  const lastRows = useRef([]);
  const rows = useMemo(() => {
    if (!batch) return [];
    const out = [];
    for (const lane of snap.lanes) for (const item of lane.items) if (item.id.startsWith(`${batch}:`)) out.push(item);
    if (!out.length) return lastRows.current;
    const byId = new Map(lastRows.current.map((r) => [r.id, r]));
    out.forEach((r) => byId.set(r.id, r));
    lastRows.current = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    return lastRows.current;
  }, [snap, batch]);
  const finished = batch && rows.length > 0 && rows.every((r) => !['waiting', 'working'].includes(r.state));
  const counts = rows.reduce((m, r) => ({ ...m, [r.state]: (m[r.state] || 0) + 1 }), {});

  return (
    <Modal show={show} onClose={onClose} title={batch ? 'Screening resumes' : 'Upload resumes'} width="640px"
      footer={<>
        <button className="btn btn-outline" onClick={onClose}>{batch ? (finished ? 'Close' : 'Close — keep screening in the background') : 'Cancel'}</button>
        {!batch && (
          <button className="btn btn-primary" disabled={!files.length || !roleIds.length} onClick={start}>
            Add & screen {files.length || ''}{roleIds.length > 1 ? ` × ${roleIds.length} roles` : ''}
          </button>
        )}
      </>}
    >
      {!batch ? (
        <>
          <p className="ats-muted" style={{ marginTop: 0 }}>
            Each resume becomes a candidate on every role you tick, and is scored against that role's criteria.
            Name, email and phone are read from the resume; anyone already on a role with the same email or phone is skipped there.
            {useAi && <> Resumes are also read by AI (switched on for your company).</>}
          </p>
          <div className="form-group">
            <label className="form-label">Roles to screen for</label>
            <div className="ats-role-picks">
              {roleOptions.map((j) => (
                <label key={j.id} className={roleIds.includes(j.id) ? 'on' : ''}>
                  <input type="checkbox" checked={roleIds.includes(j.id)} onChange={() => toggleRole(j.id)} />
                  <span>{j.title}{j.department ? <span className="ats-muted"> · {j.department}</span> : null}</span>
                  {!criteriaByJob[j.id] && <span className="badge badge-secondary" style={{ fontSize: 10 }} title="Scores appear once criteria are set for this role">no criteria yet</span>}
                </label>
              ))}
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Resumes (PDF / Word, up to {MAX_FILES}, 5 MB each)</label>
              <input className="form-input" type="file" multiple accept={RESUME_ACCEPT} onChange={(e) => pick(e.target.files)} />
              {tooBig > 0 && <div className="form-hint" style={{ color: 'var(--danger)' }}>{tooBig} file{tooBig === 1 ? ' is' : 's are'} over 5 MB and will be skipped.</div>}
            </div>
            <div className="form-group" style={{ maxWidth: 180 }}>
              <label className="form-label">Source</label>
              <select className="form-select" value={source} onChange={(e) => setSource(e.target.value)}>
                {MANUAL_SOURCES.filter((s) => s !== 'Referral').map((s) => <option key={s}>{s}</option>)}
              </select>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="ats-muted" style={{ fontSize: 12, marginBottom: 6 }}>
            {finished ? 'Finished' : 'Working'} — {counts.done || 0} added{counts.skipped ? `, ${counts.skipped} skipped` : ''}{counts.error ? `, ${counts.error} failed` : ''}
            {(counts.waiting || counts.working) ? `, ${(counts.waiting || 0) + (counts.working || 0)} to go` : ''}.
            {!finished && ' You can close this window: screening carries on, and you can start another upload for another role.'}
          </div>
          <ul className="ats-upload-list">
            {rows.map((r) => (
              <li key={r.id} className={r.state}>
                <i className={`fas ${ICON[r.state] || 'fa-clock'}`} />
                <div>
                  <div className="ats-upload-file">{r.label}</div>
                  {r.note && <div className="ats-muted" style={{ fontSize: 11 }}>{r.note}</div>}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
