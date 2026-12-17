import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import JoiningLinkReadyModal from '@/components/JoiningLinkReadyModal';
import { approveCandidate } from '@/services/recruitmentFlowService';
import { joiningLink, whatsappShareUrl } from '@/services/joiningService';
import { missingEssentials } from '@/lib/ats/candidateDetails';
import { APPROVED_STAGE } from '@/lib/recruitmentFlow';

// Approve → joiner link (16 Dec 2026). HR approves one candidate or several
// (from the ATS ranking or the pipeline); each gets a joiner link for their
// documents, pre-filled with what their resume gave, and moves on to
// Document Collection. The link then lives on Joining Forms, where HR
// finalises the joiner as an employee.

export default function ApproveCandidateModal({ targets = [], onClose, tenant, profile, onDone }) {
  const [joinDate, setJoinDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState(null); // [{ referral, invite, reused, error }]
  const show = targets.length > 0;

  useEffect(() => { if (show) { setJoinDate(''); setResults(null); setBusy(false); } }, [show]);

  const run = async () => {
    setBusy(true);
    const out = [];
    for (const { referral, job } of targets) {
      // One at a time: each link takes the next temporary code.
      const res = await approveCandidate({ tenantId: tenant.id, profileId: profile.id, referral, job, expectedJoinDate: joinDate || null });
      out.push({ referral, invite: res.data || null, reused: !!res.reused, error: res.error?.message || '', stageError: res.stageError?.message || '', noDocuments: res.noDocuments });
    }
    setBusy(false);
    setResults(out);
    const ok = out.filter((r) => r.invite).length;
    if (ok) showToast(`${ok} candidate${ok === 1 ? '' : 's'} approved — joiner link${ok === 1 ? '' : 's'} ready`, 'success');
    if (out.some((r) => r.error)) showToast(`${out.filter((r) => r.error).length} could not be approved`, 'error');
    if (out.length === 1 && out[0].invite) {
      const r = out[0];
      if (r.reused) showToast(`${r.referral.candidate_name} already had a joiner link — shown again`, 'info');
      if (r.noDocuments) showToast('Your Document List is empty, so the link asks for no documents — add them on Joining Forms', 'warning');
      if (r.stageError) showToast(`Link made, but the stage did not move: ${r.stageError}`, 'warning');
    }
    onDone?.(out);
  };

  const copy = async (invite) => {
    try { await navigator.clipboard.writeText(joiningLink(invite.token)); showToast('Link copied', 'success'); } catch { window.prompt('Copy this link', joiningLink(invite.token)); }
  };

  // One candidate approved: the usual "joiner link ready" view with Copy / WhatsApp / Email.
  if (results && results.length === 1 && results[0].invite) {
    return <JoiningLinkReadyModal invite={results[0].invite} company={tenant?.company_name || ''} onClose={onClose} />;
  }

  return (
    <Modal show={show} onClose={onClose} title={results ? 'Approved' : `Approve ${targets.length === 1 ? targets[0].referral.candidate_name : `${targets.length} candidates`}`} width="620px"
      footer={results ? (
        <>
          <Link className="btn btn-outline" to="/joining-forms">Open Joining Forms</Link>
          <button className="btn btn-primary" onClick={onClose}>Done</button>
        </>
      ) : (
        <>
          <button className="btn btn-outline" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-success" onClick={run} disabled={busy}>
            {busy ? 'Creating links…' : <><i className="fas fa-user-check" style={{ marginRight: 6 }} />Approve & create joiner link{targets.length === 1 ? '' : 's'}</>}
          </button>
        </>
      )}
    >
      {!results ? (
        <>
          <p style={{ fontSize: 13, marginTop: 0 }}>
            Each approved candidate gets a <b>joiner link</b> to fill their joining form and upload the documents your company asks for
            (Joining Forms → Document List, the ones marked required). Their name, father&apos;s name, contact and education from the resume are filled in for them to check.
            They move to <b>{APPROVED_STAGE}</b> in the Recruitment Pipeline.
          </p>
          <div className="table-wrap" style={{ marginBottom: 12 }}>
            <table style={{ fontSize: 12 }}>
              <thead><tr><th>Candidate</th><th>Job</th><th>Still missing</th></tr></thead>
              <tbody>
                {targets.map(({ referral, job }) => {
                  const miss = missingEssentials(referral.candidate_details || {}, { email: referral.candidate_email, phone: referral.candidate_phone });
                  return (
                    <tr key={referral.id}>
                      <td><b>{referral.candidate_name}</b><div style={{ color: 'var(--text-muted)' }}>{[referral.candidate_email, referral.candidate_phone].filter(Boolean).join(' · ') || 'no email / phone'}</div></td>
                      <td>{job?.title || '—'}</td>
                      <td style={{ color: miss.length ? 'var(--warning)' : 'var(--success)' }}>{miss.length ? miss.join(', ') : 'Nothing'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="form-group" style={{ maxWidth: 240, marginBottom: 0 }}>
            <label className="form-label">Expected joining date</label>
            <input className="form-input" type="date" value={joinDate} onChange={(e) => setJoinDate(e.target.value)} />
            <div className="form-hint">Optional — can be set on Joining Forms later.</div>
          </div>
        </>
      ) : (
        <div className="table-wrap">
          <table style={{ fontSize: 12 }}>
            <thead><tr><th>Candidate</th><th>Joiner link</th><th /></tr></thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.referral.id}>
                  <td><b>{r.referral.candidate_name}</b></td>
                  <td>
                    {r.invite ? (
                      <>
                        <span className="badge badge-info">{r.invite.temp_code}</span>
                        {r.reused && <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>already had a link</span>}
                        {r.noDocuments && <div style={{ color: 'var(--warning)' }}>Your Document List is empty — add documents to the link on Joining Forms.</div>}
                        {r.stageError && <div style={{ color: 'var(--warning)' }}>Link made, but the stage did not move: {r.stageError}</div>}
                      </>
                    ) : <span style={{ color: 'var(--danger)' }}>{r.error}</span>}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {r.invite && (
                      <>
                        <button className="btn btn-outline btn-sm" onClick={() => copy(r.invite)}><i className="fas fa-link" /> Copy</button>
                        <a className="btn btn-outline btn-sm" style={{ marginLeft: 6 }} href={whatsappShareUrl(r.invite, tenant?.company_name || '')} target="_blank" rel="noopener noreferrer">
                          <i className="fab fa-whatsapp" style={{ color: '#25D366' }} /> WhatsApp
                        </a>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
