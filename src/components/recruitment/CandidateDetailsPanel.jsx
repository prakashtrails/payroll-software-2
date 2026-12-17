import { useEffect, useState } from 'react';
import { showToast } from '@/components/Toast';
import CandidateDetailsFields from './CandidateDetailsFields';
import { updateCandidate } from '@/services/hiringService';
import { readStoredResume } from '@/services/recruitmentFlowService';
import { composeName, mergeDetails, missingEssentials, splitName, DETAIL_KEYS } from '@/lib/ats/candidateDetails';
import { fmt } from '@/lib/helpers';

// A candidate's essentials on the Recruitment Pipeline's Manage view: shown,
// edited by HR, or filled from the stored resume — for referrals made from
// the web or the mobile app, which arrive with only a name and contact.

const blank = () => ({ ...Object.fromEntries(DETAIL_KEYS.map((k) => [k, ''])), education: [] });

/** Saved details, or (an older candidate) the name split from candidate_name. */
function startingDetails(referral) {
  const saved = referral?.candidate_details || {};
  const d = { ...blank(), ...saved, education: saved.education || [] };
  if (!d.first_name && !d.last_name) Object.assign(d, splitName(referral?.candidate_name));
  return d;
}

export default function CandidateDetailsPanel({ referral, useAi = false, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [details, setDetails] = useState(() => startingDetails(referral));
  const [email, setEmail] = useState(referral?.candidate_email || '');
  const [phone, setPhone] = useState(referral?.candidate_phone || '');
  const [filled, setFilled] = useState(() => new Set());
  const [busy, setBusy] = useState('');

  useEffect(() => {
    setEditing(false); setFilled(new Set());
    setDetails(startingDetails(referral)); setEmail(referral?.candidate_email || ''); setPhone(referral?.candidate_phone || '');
  }, [referral]);

  const saved = referral?.candidate_details || {};
  const missing = missingEssentials(startingDetails(referral), { email: referral?.candidate_email, phone: referral?.candidate_phone });

  const fillFromResume = async () => {
    setBusy('read');
    const res = await readStoredResume(referral.resume_file_path, { useAi });
    setBusy('');
    if (res.error || !res.details) return showToast(`Could not read the resume: ${res.error || 'no text'}`, 'error');
    const merged = mergeDetails(details, res.details);
    const got = new Set(DETAIL_KEYS.filter((k) => !String(details[k] || '').trim() && String(merged[k] || '').trim()));
    if (!(details.education || []).length && merged.education.length) got.add('education');
    setDetails(merged);
    if (!email.trim() && res.email) { setEmail(res.email); got.add('email'); }
    if (!phone.trim() && res.phone) { setPhone(res.phone); got.add('phone'); }
    setFilled(got);
    setEditing(true);
    showToast(got.size ? `${got.size} field${got.size === 1 ? '' : 's'} filled from the resume — check and save` : 'Nothing new found on the resume', got.size ? 'success' : 'info');
  };

  const save = async () => {
    if (String(details.first_name || '').trim().length < 2) return showToast('Enter the first name', 'error');
    setBusy('save');
    const { error } = await updateCandidate(referral.id, {
      candidate_name: composeName(details), candidate_email: email, candidate_phone: phone, candidate_details: details,
    });
    setBusy('');
    if (error) return showToast(`Could not save: ${error.message}`, 'error');
    showToast('Candidate details saved', 'success');
    setEditing(false);
    setFilled(new Set());
    onSaved?.();
  };

  const row = (label, value) => (value ? <div style={{ display: 'flex', gap: 8, padding: '2px 0' }}><span style={{ color: 'var(--text-muted)', minWidth: 120 }}>{label}</span><span>{value}</span></div> : null);

  return (
    <div style={{ marginBottom: 14, border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
        <label className="form-label" style={{ margin: 0, flex: 1 }}>Candidate details</label>
        {referral.resume_file_path && !editing && (
          <button className="btn btn-outline btn-sm" disabled={!!busy} onClick={fillFromResume}>
            {busy === 'read' ? 'Reading…' : <><i className="fas fa-wand-magic-sparkles" style={{ marginRight: 4 }} />Fill blanks from resume</>}
          </button>
        )}
        {!editing && <button className="btn btn-outline btn-sm" onClick={() => setEditing(true)}><i className="fas fa-pen" style={{ marginRight: 4 }} />Edit</button>}
      </div>

      {editing ? (
        <>
          <div className="form-row">
            <div className="form-group"><label className="form-label">Email</label>
              <input className="form-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} style={filled.has('email') ? { background: 'var(--primary-light)' } : undefined} /></div>
            <div className="form-group"><label className="form-label">Phone</label>
              <input className="form-input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} style={filled.has('phone') ? { background: 'var(--primary-light)' } : undefined} /></div>
          </div>
          <CandidateDetailsFields value={details} filled={filled}
            onChange={(next, key) => { setDetails(next); if (key) setFilled((s) => { const n = new Set(s); n.delete(key); return n; }); }} />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => { setEditing(false); setFilled(new Set()); setDetails(startingDetails(referral)); setEmail(referral.candidate_email || ''); setPhone(referral.candidate_phone || ''); }}>Cancel</button>
            <button className="btn btn-primary btn-sm" disabled={!!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save details'}</button>
          </div>
        </>
      ) : (
        <div style={{ fontSize: 12 }}>
          {row('Name', [saved.first_name, saved.middle_name, saved.last_name].filter(Boolean).join(' ') || referral.candidate_name)}
          {row("Father's name", saved.father_name)}
          {row('Date of birth', saved.date_of_birth ? fmt.date(saved.date_of_birth) : '')}
          {row('Gender', [saved.gender, saved.marital_status].filter(Boolean).join(' · '))}
          {row('Address', [saved.address, saved.city, saved.state, saved.pincode].filter(Boolean).filter((v, i, a) => i === 0 || !String(a[0]).includes(v)).join(', '))}
          {row('Experience', [saved.experience_years ? `${saved.experience_years} yrs` : '', saved.current_designation, saved.current_company].filter(Boolean).join(' · '))}
          {row('CTC / notice', [saved.current_ctc && `current ${saved.current_ctc}`, saved.expected_ctc && `expected ${saved.expected_ctc}`, saved.notice_period && `notice ${saved.notice_period}`].filter(Boolean).join(' · '))}
          {(saved.education || []).length > 0 && (
            <div style={{ padding: '2px 0' }}>
              <span style={{ color: 'var(--text-muted)' }}>Education</span>
              <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>
                {saved.education.map((e, i) => <li key={`${e.qualification}-${i}`}>{[e.qualification, e.institute, e.board, e.year, e.score].filter(Boolean).join(' · ')}</li>)}
              </ul>
            </div>
          )}
          {missing.length > 0 && <div style={{ color: 'var(--warning)', marginTop: 4 }}>Missing: {missing.join(', ')}</div>}
        </div>
      )}
    </div>
  );
}
