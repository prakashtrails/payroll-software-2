import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import Header from '@/components/Header';
import CareersSettingsCard from '@/components/CareersSettingsCard';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import { useAuth } from '@/context/AuthContext';
import { useFeatures } from '@/context/FeatureContext';
import { JOB_TYPES, listJobPostings, createJobPosting, updateJobPosting, deleteJobPosting } from '@/services/hiringService';
import { fmt, timeAgo } from '@/lib/helpers';
import ChipInput from '@/components/ats/ChipInput';
import { getJobKeywords, saveJobKeywords } from '@/services/recruitmentFlowService';
import { JOB_PLATFORMS, cleanPlatforms, jobShareText } from '@/lib/recruitmentFlow';
import { suggestCriteriaFromJob } from '@/lib/ats/atsEngine';
import { SKILL_LIBRARY } from '@/lib/ats/skillLibrary';

/** The company's public careers page, if it is switched on — the "Apply" link for outside platforms. */
const careersUrl = (tenant) => (tenant?.careers_enabled && tenant?.careers_slug ? `${window.location.origin}/careers/${tenant.careers_slug}` : '');

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); showToast('Copied — paste it on Naukri, LinkedIn, WhatsApp…', 'success'); } catch { window.prompt('Copy this text', text); }
}

const POSTING_STATUS_BADGE = { Open: 'badge-success', 'On Hold': 'badge-warning', Closed: 'badge-danger' };

const EMPTY_POSTING_FORM = {
  title: '', department: '', location: '', employment_type: 'Full-time', experience_required: '',
  openings: 1, description: '', responsibilities: '', requirements: '', referral_bonus: '', closing_date: '',
  posted_on: [],
};
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

function PostingModal({ show, onClose, posting, onSaved }) {
  const { tenant, profile } = useAuth();
  const [form, setForm] = useState(EMPTY_POSTING_FORM);
  const [saving, setSaving] = useState(false);
  // Skill keywords: the job's must-have / good-to-have skills in Resume Screening (ats_job_criteria).
  const [must, setMust] = useState([]);
  const [nice, setNice] = useState([]);
  const [loadedKw, setLoadedKw] = useState({ must: [], nice: [] });
  const [otherPlatform, setOtherPlatform] = useState([]);

  useEffect(() => {
    if (!show) return;
    setMust([]); setNice([]); setLoadedKw({ must: [], nice: [] });
    const others = (posting?.posted_on || []).filter((x) => !JOB_PLATFORMS.includes(x));
    setOtherPlatform(others);
    if (posting) {
      getJobKeywords(posting.id).then((kw) => {
        setMust(kw.must); setNice(kw.nice); setLoadedKw({ must: kw.must, nice: kw.nice });
      });
    }
    setForm(posting ? {
      title: posting.title, department: posting.department, location: posting.location,
      employment_type: posting.employment_type, experience_required: posting.experience_required,
      openings: posting.openings, description: posting.description, responsibilities: posting.responsibilities,
      requirements: posting.requirements, referral_bonus: posting.referral_bonus || '', closing_date: posting.closing_date || '',
      posted_on: (posting.posted_on || []).filter((x) => JOB_PLATFORMS.includes(x)),
    } : EMPTY_POSTING_FORM);
  }, [show, posting]);

  const togglePlatform = (pl) => setForm((f) => ({ ...f, posted_on: f.posted_on.includes(pl) ? f.posted_on.filter((x) => x !== pl) : [...f.posted_on, pl] }));

  /** Fills the keyword boxes from the description typed above (what Resume Screening would suggest). */
  const suggestKeywords = () => {
    const c = suggestCriteriaFromJob(form);
    const add = (list, more) => [...list, ...more.filter((m) => !list.some((x) => x.toLowerCase() === m.toLowerCase()))];
    setMust((m) => add(m, c.must_have));
    setNice((n) => add(n, c.nice_to_have.filter((x) => !must.some((m) => m.toLowerCase() === x.toLowerCase()))));
    if (!c.must_have.length && !c.nice_to_have.length) showToast('No known skills found in the description — type them in', 'info');
  };

  const handleSave = async () => {
    if (!form.title.trim()) return showToast('Job title is required', 'error');
    if (!form.description.trim()) return showToast('Job description is required', 'error');
    setSaving(true);
    const payload = {
      title: form.title.trim(),
      department: form.department.trim(),
      location: form.location.trim(),
      employment_type: form.employment_type,
      experience_required: form.experience_required.trim(),
      openings: parseInt(form.openings, 10) || 1,
      description: form.description.trim(),
      responsibilities: form.responsibilities.trim(),
      requirements: form.requirements.trim(),
      referral_bonus: parseFloat(form.referral_bonus) || 0,
      closing_date: form.closing_date || null,
      posted_on: cleanPlatforms([...form.posted_on, ...otherPlatform]),
    };
    let jobId = posting?.id;
    if (posting) {
      const { error } = await updateJobPosting(posting.id, payload);
      if (error) { setSaving(false); return showToast('Failed to save posting: ' + error.message, 'error'); }
    } else {
      const { data, error } = await createJobPosting({ ...payload, tenant_id: tenant.id, created_by: profile.id });
      if (error) { setSaving(false); return showToast('Failed to save posting: ' + error.message, 'error'); }
      jobId = data.id;
    }
    // The keywords go into the job's screening criteria, so every ATS score counts them.
    if (!sameList(must, loadedKw.must) || !sameList(nice, loadedKw.nice)) {
      const { error: kwErr } = await saveJobKeywords(tenant.id, { ...payload, id: jobId }, { must, nice }, profile.id);
      if (kwErr) showToast(`Posting saved, but the skill keywords could not be saved: ${kwErr.message}`, 'warning');
    }
    setSaving(false);
    showToast(posting ? 'Posting updated' : 'Job posting published', 'success');
    onSaved();
    onClose();
  };

  return (
    <Modal show={show} onClose={onClose} title={posting ? 'Edit Job Posting' : 'New Job Posting'} width="600px"
      footer={<>
        <button className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button className="btn btn-outline" disabled={!form.title.trim() || !form.description.trim()}
          onClick={() => copyText(jobShareText(form, { company: tenant?.company_name, keywords: [...must, ...nice], applyUrl: careersUrl(tenant) }))}>
          <i className="fas fa-copy" /> Copy for other platforms
        </button>
        <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <><div className="spinner" style={{ width: 16, height: 16, borderWidth: 2 }} /> Saving…</> : <><i className="fas fa-check" /> {posting ? 'Save' : 'Publish'}</>}
        </button>
      </>}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="form-row">
          <div className="form-group">
            <label className="form-label">Job Title *</label>
            <input className="form-input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label">Department</label>
            <input className="form-input" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} />
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label className="form-label">Location</label>
            <input className="form-input" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="e.g. Mumbai / Remote" />
          </div>
          <div className="form-group">
            <label className="form-label">Employment Type</label>
            <select className="form-select" value={form.employment_type} onChange={(e) => setForm({ ...form, employment_type: e.target.value })}>
              {JOB_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label className="form-label">Experience Required</label>
            <input className="form-input" value={form.experience_required} onChange={(e) => setForm({ ...form, experience_required: e.target.value })} placeholder="e.g. 2-4 years" />
          </div>
          <div className="form-group">
            <label className="form-label">Openings</label>
            <input className="form-input" type="number" min="1" value={form.openings} onChange={(e) => setForm({ ...form, openings: e.target.value })} />
          </div>
        </div>
        <div className="form-group">
          <label className="form-label">Job Description *</label>
          <textarea className="form-input" rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What is this role about?" />
        </div>
        <div className="form-group">
          <label className="form-label">Responsibilities</label>
          <textarea className="form-input" rows={3} value={form.responsibilities} onChange={(e) => setForm({ ...form, responsibilities: e.target.value })} />
        </div>
        <div className="form-group">
          <label className="form-label">Requirements</label>
          <textarea className="form-input" rows={3} value={form.requirements} onChange={(e) => setForm({ ...form, requirements: e.target.value })} />
        </div>
        <div className="form-group">
          <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Skill keywords — must have</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={suggestKeywords} disabled={!form.description.trim() && !form.requirements.trim()}>
              <i className="fas fa-wand-magic-sparkles" style={{ marginRight: 4 }} />Suggest from the description
            </button>
          </label>
          <ChipInput value={must} onChange={setMust} suggestions={SKILL_LIBRARY.map((x) => x.name)} placeholder="e.g. Tally, GST returns, Hallmarking — Enter after each" />
          <div className="form-hint">Resume Screening scores every candidate of this job on these (with the job description). Add your own words too.</div>
        </div>
        <div className="form-group">
          <label className="form-label">Skill keywords — good to have</label>
          <ChipInput value={nice} onChange={setNice} suggestions={SKILL_LIBRARY.map((x) => x.name)} placeholder="Extra points if the resume has them" />
        </div>
        <div className="form-group">
          <label className="form-label">Also posted on</label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {JOB_PLATFORMS.map((pl) => (
              <button key={pl} type="button" className={`btn btn-sm ${form.posted_on.includes(pl) ? 'btn-primary' : 'btn-outline'}`} onClick={() => togglePlatform(pl)}>{pl}</button>
            ))}
          </div>
          <div style={{ marginTop: 6 }}>
            <ChipInput value={otherPlatform} onChange={setOtherPlatform} placeholder="Other platform — type and press Enter" max={8} />
          </div>
          <div className="form-hint">Where else this job is advertised. On Add Candidate, “Job Portal” candidates can be marked with the portal they came from.</div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label className="form-label">Referral Bonus (₹)</label>
            <input className="form-input" type="number" min="0" value={form.referral_bonus} onChange={(e) => setForm({ ...form, referral_bonus: e.target.value })} placeholder="Optional" />
          </div>
          <div className="form-group">
            <label className="form-label">Closing Date</label>
            <input className="form-input" type="date" value={form.closing_date} onChange={(e) => setForm({ ...form, closing_date: e.target.value })} />
          </div>
        </div>
      </div>
    </Modal>
  );
}

export default function HiringPage() {
  const { tenant, profile, refreshProfile } = useAuth();
  const canManage = profile?.role === 'admin';
  const { isEnabled } = useFeatures();

  const [tab, setTab] = useState('open');
  const [postings, setPostings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(new Set());
  const [postingModal, setPostingModal] = useState(null); // 'new' | posting object | null

  const fetchPostings = useCallback(async () => {
    if (!tenant) return;
    setLoading(true);
    const { data, error } = await listJobPostings(tenant.id);
    if (error) showToast('Failed to load job postings: ' + error.message, 'error');
    else setPostings(data);
    setLoading(false);
  }, [tenant]);

  useEffect(() => { fetchPostings(); }, [fetchPostings]);

  const toggleExpand = (id) => setExpanded((prev) => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  const openPostings = postings.filter((p) => p.status === 'Open');

  const handlePostingStatus = async (posting, status) => {
    const { error } = await updateJobPosting(posting.id, { status });
    if (error) return showToast('Failed to update: ' + error.message, 'error');
    fetchPostings();
  };

  const handleDeletePosting = async (posting) => {
    if (!confirm(`Delete "${posting.title}"? This also removes any referrals against it.`)) return;
    const { error } = await deleteJobPosting(posting.id);
    if (error) return showToast('Delete failed: ' + error.message, 'error');
    showToast('Posting deleted', 'success');
    fetchPostings();
  };

  const TABS = canManage ? [{ id: 'open', label: 'Open Positions' }, { id: 'manage', label: 'Manage Postings' }] : [];

  return (
    <>
      <Header
        title="Hiring"
        breadcrumb="Open positions at your company"
        actions={
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {TABS.length > 0 && (
              <div style={{ display: 'flex', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setTab(t.id)}
                    style={{
                      padding: '6px 14px', fontSize: 12, fontWeight: 600, border: 'none', cursor: 'pointer',
                      background: tab === t.id ? 'var(--primary)' : 'transparent',
                      color: tab === t.id ? '#fff' : 'var(--text-muted)',
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}
            {canManage && tab === 'manage' && (
              <button className="btn btn-primary btn-sm" onClick={() => setPostingModal('new')}>
                <i className="fas fa-plus" /> New Posting
              </button>
            )}
            <Link to="/refer" className="btn btn-outline btn-sm"><i className="fas fa-user-plus" /> My Referrals</Link>
          </div>
        }
      />

      <div className="page-content">
        {canManage && isEnabled('careers_page') && <CareersSettingsCard tenant={tenant} onSaved={refreshProfile} />}
        {loading ? (
          <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-muted)' }}>
            <div className="spinner" style={{ margin: '0 auto 16px' }} />Loading…
          </div>
        ) : (
          <>
            {tab === 'open' && (
              openPostings.length === 0 ? (
                <div className="card" style={{ padding: 48, textAlign: 'center', color: 'var(--text-muted)' }}>
                  No open positions right now — check back soon.
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 16 }}>
                  {openPostings.map((p) => (
                    <div key={p.id} className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div>
                        <h3 style={{ margin: '0 0 6px' }}>{p.title}</h3>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <span className="badge badge-info">{p.employment_type}</span>
                          {p.department && <span className="badge">{p.department}</span>}
                          {p.location && <span className="badge">{p.location}</span>}
                        </div>
                      </div>
                      {p.experience_required && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}><i className="fas fa-briefcase" style={{ marginRight: 6 }} />{p.experience_required}</div>}
                      {p.referral_bonus > 0 && (
                        <div style={{ fontSize: 12, color: 'var(--success)', background: 'var(--success-light)', padding: '5px 10px', borderRadius: 6 }}>
                          <i className="fas fa-gift" /> Refer &amp; earn {fmt(p.referral_bonus)}
                        </div>
                      )}
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                        {expanded.has(p.id) ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, whiteSpace: 'pre-wrap' }}>
                            <div>{p.description}</div>
                            {p.responsibilities && <div><strong>Responsibilities</strong><br />{p.responsibilities}</div>}
                            {p.requirements && <div><strong>Requirements</strong><br />{p.requirements}</div>}
                          </div>
                        ) : (
                          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' }}>
                            {p.description}
                          </div>
                        )}
                        <button className="btn btn-outline btn-sm" style={{ marginTop: 8 }} onClick={() => toggleExpand(p.id)}>
                          {expanded.has(p.id) ? 'Show less' : 'View full JD'}
                        </button>
                      </div>
                      <Link to={`/refer?job=${p.id}`} className="btn btn-primary" style={{ marginTop: 'auto', textAlign: 'center' }}>
                        <i className="fas fa-user-plus" /> Refer a Candidate
                      </Link>
                    </div>
                  ))}
                </div>
              )
            )}

            {tab === 'manage' && canManage && (
              <div className="card">
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Title</th><th>Department</th><th>Type</th><th>Openings</th><th>Also posted on</th><th>Status</th><th>Posted</th><th>Actions</th></tr></thead>
                    <tbody>
                      {postings.length === 0 ? (
                        <tr><td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 40 }}>No job postings yet.</td></tr>
                      ) : postings.map((p) => (
                        <tr key={p.id}>
                          <td style={{ fontWeight: 600 }}>{p.title}</td>
                          <td>{p.department || '—'}</td>
                          <td>{p.employment_type}</td>
                          <td>{p.openings}</td>
                          <td style={{ fontSize: 11 }}>{(p.posted_on || []).length ? p.posted_on.join(', ') : <span style={{ color: 'var(--text-muted)' }}>CrewCore only</span>}</td>
                          <td><span className={`badge ${POSTING_STATUS_BADGE[p.status] || 'badge'}`}>{p.status}</span></td>
                          <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{timeAgo(p.created_at)}</td>
                          <td>
                            <div style={{ display: 'flex', gap: 4 }}>
                              <button className="btn btn-outline btn-icon btn-sm" title="Edit" onClick={() => setPostingModal(p)}><i className="fas fa-edit" /></button>
                              <button className="btn btn-outline btn-icon btn-sm" title="Copy for other platforms (Naukri, LinkedIn, WhatsApp…)" onClick={async () => {
                                const kw = await getJobKeywords(p.id);
                                copyText(jobShareText(p, { company: tenant?.company_name, keywords: [...kw.must, ...kw.nice], applyUrl: careersUrl(tenant) }));
                              }}><i className="fas fa-copy" /></button>
                              {p.status !== 'Closed' ? (
                                <button className="btn btn-outline btn-icon btn-sm" title="Close posting" onClick={() => handlePostingStatus(p, 'Closed')}><i className="fas fa-times-circle" /></button>
                              ) : (
                                <button className="btn btn-outline btn-icon btn-sm" title="Reopen" onClick={() => handlePostingStatus(p, 'Open')}><i className="fas fa-undo" /></button>
                              )}
                              {p.status === 'Open' && (
                                <button className="btn btn-outline btn-icon btn-sm" title="Put on hold" onClick={() => handlePostingStatus(p, 'On Hold')}><i className="fas fa-pause" /></button>
                              )}
                              <button className="btn btn-outline btn-icon btn-sm" style={{ color: 'var(--danger)' }} title="Delete" onClick={() => handleDeletePosting(p)}><i className="fas fa-trash" /></button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <PostingModal
        show={!!postingModal}
        onClose={() => setPostingModal(null)}
        posting={postingModal === 'new' ? null : postingModal}
        onSaved={fetchPostings}
      />
    </>
  );
}
