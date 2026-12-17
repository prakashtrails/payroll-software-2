import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Header from '@/components/Header';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import { useAuth } from '@/context/AuthContext';
import { useFeatures } from '@/context/FeatureContext';
import AtsCriteriaModal from '@/components/ats/AtsCriteriaModal';
import AtsReportModal from '@/components/ats/AtsReportModal';
import AtsBulkUploadModal from '@/components/ats/AtsBulkUploadModal';
import AtsRoleModal from '@/components/ats/AtsRoleModal';
import AddCandidateModal from '@/components/recruitment/AddCandidateModal';
import ApproveCandidateModal from '@/components/recruitment/ApproveCandidateModal';
import {
  listJobPostings, listAllReferrals, advanceReferralStage, getResumeUrl, uploadResume, addCandidate, saveHrRanks,
  TERMINAL_STAGES, RESUME_ACCEPT, RESUME_MAX_BYTES,
} from '@/services/hiringService';
import { hrOrder, moveRank, canApprove } from '@/lib/recruitmentFlow';
import {
  getJobCriteria, saveJobCriteria, listScreenings, getScreeningTexts, screenCandidate, listAllJobCriteria,
  screeningNeeds, attachResume,
} from '@/services/atsService';
import { enqueueSync, setQueueCriteria } from '@/services/atsQueueTasks';
import { atsQueue } from '@/lib/ats/screeningQueue';
import { VERDICTS, normalizeCriteria, suggestCriteriaFromJob, hasCriteria, scoreAgainstJobs } from '@/lib/ats/atsEngine';
import { fmt } from '@/lib/helpers';
import './AtsScreeningPage.css';

// Resume Screening (ATS) — 20261128_7. Describe the role (or pick a job),
// set what a good resume for it contains, and every candidate's resume is
// read, scored out of 100 and ranked, with the reasons. Shortlist / reject
// straight from the list. Reading and scoring run in a background queue
// (src/lib/ats/screeningQueue.js), one lane per role, so several roles
// screen at the same time and switching roles doesn't stop anything.

const ROW_STATES = {
  ...VERDICTS,
  pending: { label: 'Reading…', badge: 'badge-secondary', hint: '' },
  no_resume: { label: 'No resume', badge: 'badge-secondary', hint: 'Attach one to screen it' },
};
const STAT_ORDER = ['strong', 'possible', 'weak', 'knocked_out', 'unreadable', 'no_resume'];
const STAT_COLOR = { strong: 'var(--success)', possible: 'var(--primary)', weak: 'var(--warning)', knocked_out: 'var(--danger)', unreadable: 'var(--text-muted)', no_resume: 'var(--border)' };
const DEFAULT_REJECT = 'Resume does not match the job requirements (resume screening)';
const SORT_RANK = { strong: 0, possible: 1, weak: 2, no_criteria: 3, knocked_out: 4, pending: 5, unreadable: 6, no_resume: 7 };

const isSetupError = (e) => e && (e.code === '42P01' || e.code === 'PGRST205' || /ats_(screenings|job_criteria)/.test(e.message || ''));

export default function AtsScreeningPage() {
  const { tenant, profile } = useAuth();
  const { isEnabled } = useFeatures();
  const aiOn = isEnabled('ats_ai');
  const canCreateRole = profile?.role === 'admin';
  // Approve makes a joiner link, which only HR logins (admin — HR and HR Support) can create.
  const canApproveHere = (profile?.role === 'admin' || profile?.role === 'superadmin') && isEnabled('joining_forms');
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const [jobs, setJobs] = useState([]);
  const [candidates, setCandidates] = useState([]);
  const [baseLoaded, setBaseLoaded] = useState(false);
  const [jobId, setJobId] = useState(params.get('job') || '');
  const [criteriaRow, setCriteriaRow] = useState(undefined); // undefined = loading, null = never set
  const [screenings, setScreenings] = useState({});
  const [jobLoading, setJobLoading] = useState(false);
  const [setupMissing, setSetupMissing] = useState(false);
  const [allCriteria, setAllCriteria] = useState({}); // jobId -> criteria, for roles that have them
  const [showRole, setShowRole] = useState(false);
  const [otherRoles, setOtherRoles] = useState(undefined);
  const queue = useSyncExternalStore(atsQueue.subscribe, atsQueue.snapshot);

  const [filters, setFilters] = useState({ q: '', verdict: '', stage: 'active', sort: 'score' });
  const [selected, setSelected] = useState(() => new Set());
  const [showCriteria, setShowCriteria] = useState(false);
  const [savingCriteria, setSavingCriteria] = useState(false);
  const [reportFor, setReportFor] = useState(null);
  const [showUpload, setShowUpload] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [rejectIds, setRejectIds] = useState(null);
  const [rejectReason, setRejectReason] = useState(DEFAULT_REJECT);
  const [busy, setBusy] = useState(false);
  const [approving, setApproving] = useState([]); // [{ referral, job }]

  const screeningsRef = useRef({});
  const jobIdRef = useRef(jobId);
  const criteriaRef = useRef(null);
  const candidatesRef = useRef([]);
  const attachInput = useRef(null);
  const attachTarget = useRef(null);
  useEffect(() => { screeningsRef.current = screenings; }, [screenings]);
  useEffect(() => { jobIdRef.current = jobId; }, [jobId]);
  useEffect(() => { candidatesRef.current = candidates; }, [candidates]);

  const job = jobs.find((j) => j.id === jobId) || null;
  const criteria = useMemo(() => normalizeCriteria(criteriaRow?.criteria), [criteriaRow]);
  useEffect(() => { criteriaRef.current = criteria; }, [criteria]);
  const jobCandidates = useMemo(() => candidates.filter((c) => c.job_posting_id === jobId), [candidates, jobId]);

  // ── Loading ──────────────────────────────────────────────────────────
  const loadCandidates = useCallback(async () => {
    const { data } = await listAllReferrals(tenant.id);
    setCandidates(data);
    return data;
  }, [tenant]);

  useEffect(() => {
    if (!tenant) return;
    (async () => {
      const [{ data: jp }, cands, { data: crits }] = await Promise.all([listJobPostings(tenant.id), loadCandidates(), listAllJobCriteria(tenant.id)]);
      setJobs(jp);
      setAllCriteria(Object.fromEntries((crits || []).filter((c) => hasCriteria(c.criteria)).map((c) => [c.job_posting_id, c.criteria])));
      setBaseLoaded(true);
      setJobId((cur) => {
        if (cur && jp.some((j) => j.id === cur)) return cur;
        // Default: the open job with the most candidates still in play.
        const active = (id) => cands.filter((c) => c.job_posting_id === id && !TERMINAL_STAGES.includes(c.stage)).length;
        const pick = [...jp].sort((a, b) => (a.status === 'Closed') - (b.status === 'Closed') || active(b.id) - active(a.id))[0];
        return pick?.id || '';
      });
    })();
  }, [tenant, loadCandidates]);

  /**
   * Queues reading of new/replaced resumes and re-scoring of out-of-date
   * ones for a role. The queue keeps going when HR switches roles; a role
   * already being worked on just has its missing items added.
   */
  const runSync = useCallback((forJob, crit, cands, scrMap) => {
    if (!forJob) return;
    setQueueCriteria(forJob.id, crit);
    const items = cands
      .map((r) => ({ r, need: screeningNeeds(r, scrMap[r.id], crit), screening: scrMap[r.id] }))
      .filter((w) => w.need && !atsQueue.has(forJob.id, `sync:${w.r.id}`));
    if (items.length) enqueueSync({ tenantId: tenant.id, profileId: profile.id, job: forJob, items, useAi: aiOn });
  }, [tenant, profile, aiOn]);

  // Every finished task: show its screening if it is for the role on screen, and pick up new candidates.
  const reloadTimer = useRef(null);
  useEffect(() => atsQueue.onTaskDone(({ result }) => {
    if (!result) return;
    if (result.referral) {
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => { loadCandidates(); }, 800);
    }
    if (result.screening && result.jobId === jobIdRef.current) {
      setScreenings((s) => ({ ...s, [result.screening.referral_id]: result.screening }));
      // Criteria changed while this one was being scored: queue it again with the new ones.
      const r = (result.referral || candidatesRef.current.find((c) => c.id === result.screening.referral_id));
      const crit = criteriaRef.current;
      if (r && crit && screeningNeeds(r, result.screening, crit) === 'score') {
        const j = { id: result.jobId, title: atsQueue.snapshot().lanes.find((l) => l.key === result.jobId)?.label || '' };
        runSync(j, crit, [r], { [r.id]: result.screening });
      }
    }
  }), [loadCandidates, runSync]);
  useEffect(() => () => clearTimeout(reloadTimer.current), []);

  // Lets finished roles drop off the "screening" panel a few seconds after they finish.
  const anyFinished = queue.lanes.some((l) => l.finished);
  useEffect(() => {
    if (!anyFinished) return undefined;
    const t = setInterval(() => atsQueue.tick(), 2000);
    return () => clearInterval(t);
  }, [anyFinished]);

  useEffect(() => {
    if (!baseLoaded || !jobId) return;
    let cancelled = false;
    setJobLoading(true);
    setCriteriaRow(undefined);
    setScreenings({});
    setSelected(new Set());
    (async () => {
      const [{ data: crit, error: critErr }, { data: rows, error: scrErr }] = await Promise.all([getJobCriteria(jobId), listScreenings(jobId)]);
      if (cancelled) return;
      if (isSetupError(critErr) || isSetupError(scrErr)) {
        setSetupMissing(true);
        setCriteriaRow(null);
        setJobLoading(false);
        return;
      }
      const map = Object.fromEntries(rows.map((r) => [r.referral_id, r]));
      setCriteriaRow(crit || null);
      setScreenings(map);
      setJobLoading(false);
      const cands = candidates.filter((c) => c.job_posting_id === jobId);
      runSync(jobs.find((j) => j.id === jobId), normalizeCriteria(crit?.criteria), cands, map);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseLoaded, jobId]);

  // Deep link from the Pipeline: /resume-screening?job=<id>&candidate=<id> opens that candidate's report.
  useEffect(() => {
    const cid = params.get('candidate');
    if (cid && !jobLoading && criteriaRow !== undefined && jobCandidates.some((c) => c.id === cid)) setReportFor(cid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobLoading, criteriaRow, jobCandidates]);

  const closeReport = () => {
    setReportFor(null);
    if (params.get('candidate')) setParams(jobId ? { job: jobId } : {}, { replace: true });
  };

  const chooseJob = (id) => {
    setJobId(id);
    setParams(id ? { job: id } : {}, { replace: true });
  };

  // ── Rows ─────────────────────────────────────────────────────────────
  // Ranked by score; "Not a match" and unread files go below everyone who could still be hired.
  const byScore = (a, b) => {
    const ra = SORT_RANK[a.state] ?? 9;
    const rb = SORT_RANK[b.state] ?? 9;
    if ((ra >= 4) !== (rb >= 4)) return ra - rb;
    return (b.score ?? -1) - (a.score ?? -1) || ra - rb || new Date(b.r.created_at) - new Date(a.r.created_at);
  };
  const rankOf = (x) => x.r.hr_rank;
  const rows = useMemo(() => jobCandidates.map((r) => {
    const s = screenings[r.id];
    const state = !r.resume_file_path ? 'no_resume' : !s || s.resume_path !== r.resume_file_path ? 'pending' : s.verdict;
    return { r, s, state, score: state === 'pending' ? null : s?.score ?? null };
  }), [jobCandidates, screenings]);

  const stageRows = rows.filter(({ r }) => (
    filters.stage === 'all' ? true
      : filters.stage === 'active' ? !TERMINAL_STAGES.includes(r.stage)
        : r.stage === filters.stage
  ));
  const counts = stageRows.reduce((m, { state }) => ({ ...m, [state]: (m[state] || 0) + 1 }), {});

  const visible = stageRows
    .filter(({ r, state }) => {
      if (filters.verdict && state !== filters.verdict) return false;
      const q = filters.q.trim().toLowerCase();
      if (!q) return true;
      const s = screenings[r.id];
      return `${r.candidate_name} ${r.candidate_email} ${r.candidate_phone} ${(s?.parsed?.skills_found || []).join(' ')}`.toLowerCase().includes(q);
    })
    .sort((a, b) => {
      if (filters.sort === 'newest') return new Date(b.r.created_at) - new Date(a.r.created_at);
      if (filters.sort === 'experience') return (b.s?.parsed?.experience?.years ?? -1) - (a.s?.parsed?.experience?.years ?? -1);
      return byScore(a, b);
    });
  // HR's own order (referrals.hr_rank): her ranked candidates first, the rest after in score order.
  if (filters.sort === 'hr') visible.splice(0, visible.length, ...hrOrder(visible, rankOf));

  // ── Actions ──────────────────────────────────────────────────────────
  const handleSaveCriteria = async (next) => {
    setSavingCriteria(true);
    const { error } = await saveJobCriteria(tenant.id, jobId, next, profile.id);
    setSavingCriteria(false);
    if (error) return showToast(isSetupError(error) ? 'Resume screening is not set up yet — the database update is pending.' : `Could not save: ${error.message}`, 'error');
    setCriteriaRow({ criteria: next, updated_at: new Date().toISOString() });
    setAllCriteria((m) => ({ ...m, [jobId]: next }));
    setShowCriteria(false);
    showToast('Criteria saved — ranking candidates', 'success');
    runSync(job, next, jobCandidates, screeningsRef.current);
  };

  const refreshAndSync = async () => {
    const cands = await loadCandidates();
    runSync(job, criteria, cands.filter((c) => c.job_posting_id === jobId), screeningsRef.current);
  };

  // A role described from this page: open its criteria straight away, pre-filled from the description.
  const onRoleCreated = async (created) => {
    setShowRole(false);
    const { data: jp } = await listJobPostings(tenant.id);
    setJobs(jp.some((j) => j.id === created.id) ? jp : [created, ...jp]);
    chooseJob(created.id);
    showToast(`${created.title} saved — check the criteria read from the description, then upload resumes`, 'success');
    setTimeout(() => setShowCriteria(true), 300);
  };

  const openResume = async (path) => {
    const { url, error } = await getResumeUrl(path);
    if (error || !url) return showToast('Could not open resume', 'error');
    window.open(url, '_blank', 'noopener');
  };

  const rescreenOne = async (r) => {
    setBusy(true);
    const { data, error } = await screenCandidate(tenant.id, r, profile.id, criteria, { useAi: aiOn });
    setBusy(false);
    if (error) return showToast(`Could not re-read: ${error.message}`, 'error');
    setScreenings((s) => ({ ...s, [r.id]: data }));
    showToast('Resume read again', 'success');
  };

  const shortlist = async (ids) => {
    const targets = jobCandidates.filter((r) => ids.includes(r.id) && r.stage === 'Applied');
    if (!targets.length) return showToast('Only candidates still at "Applied" can be shortlisted from here', 'error');
    setBusy(true);
    let ok = 0;
    for (const r of targets) {
      const { error } = await advanceReferralStage(r.id, 'Shortlisted');
      if (!error) ok++;
    }
    setBusy(false);
    setSelected(new Set());
    showToast(`${ok} candidate${ok === 1 ? '' : 's'} shortlisted${ok < targets.length ? ` — ${targets.length - ok} failed` : ''}`, ok ? 'success' : 'error');
    await loadCandidates();
  };

  const confirmReject = async () => {
    const reason = rejectReason.trim();
    if (!reason) return showToast('A rejection reason is required', 'error');
    const targets = jobCandidates.filter((r) => rejectIds.includes(r.id) && !TERMINAL_STAGES.includes(r.stage));
    setBusy(true);
    let ok = 0;
    for (const r of targets) {
      const { error } = await advanceReferralStage(r.id, 'Rejected', { rejection_reason: reason });
      if (!error) ok++;
    }
    setBusy(false);
    setRejectIds(null);
    setSelected(new Set());
    showToast(`${ok} candidate${ok === 1 ? '' : 's'} rejected`, ok ? 'success' : 'error');
    await loadCandidates();
  };

  /**
   * HR moves a candidate one place up / down (next to the neighbour she sees,
   * filters or not) or to the top. The whole job's order gets ranks, so the
   * order is kept for both HR logins.
   */
  const moveCandidate = async (r, dir) => {
    const i = visible.findIndex((x) => x.r.id === r.id);
    const full = hrOrder([...rows].sort(byScore), rankOf);
    const neighbour = dir === 'top' ? full[0] : visible[i + (dir === 'up' ? -1 : 1)];
    if (!neighbour || neighbour.r.id === r.id) return;
    const to = full.findIndex((x) => x.r.id === neighbour.r.id) + 1;
    const updates = moveRank(full, r.id, { to }, (x) => x.r.id, rankOf);
    if (!updates.length) return;
    const ranks = new Map(updates.map((u) => [u.id, u.hr_rank]));
    setCandidates((list) => list.map((c) => (ranks.has(c.id) ? { ...c, hr_rank: ranks.get(c.id) } : c)));
    const { error } = await saveHrRanks(updates);
    if (error) {
      showToast(`Could not save the order: ${error.message}`, 'error');
      loadCandidates();
    }
  };

  const approve = (ids) => {
    const targets = jobCandidates.filter((r) => ids.includes(r.id) && canApprove(r).ok);
    if (!targets.length) return showToast('None of these can be approved (rejected, or a joiner link was already sent)', 'error');
    setApproving(targets.map((r) => ({ referral: r, job })));
  };

  const startAttach = (r) => { attachTarget.current = r; attachInput.current?.click(); };
  const onAttachFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const r = attachTarget.current;
    if (!file || !r) return;
    if (file.size > RESUME_MAX_BYTES) return showToast('Resume must be 5 MB or smaller', 'error');
    setBusy(true);
    const { path, error } = await uploadResume(tenant.id, profile.id, file);
    const { error: e2 } = path ? await attachResume(r.id, path) : { error };
    setBusy(false);
    if (error || e2) return showToast(`Could not attach: ${(error || e2).message}`, 'error');
    showToast('Resume attached — screening it now', 'success');
    refreshAndSync();
  };

  const toggle = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allVisibleSelected = visible.length > 0 && visible.every(({ r }) => selected.has(r.id));
  const toggleAll = () => setSelected(allVisibleSelected ? new Set() : new Set(visible.map(({ r }) => r.id)));
  const selectedIds = [...selected].filter((id) => visible.some(({ r }) => r.id === id));
  const strongApplied = visible.filter(({ r, state }) => state === 'strong' && r.stage === 'Applied');

  const report = reportFor ? rows.find(({ r }) => r.id === reportFor) : null;

  // "Fit for other roles": the saved resume text scored against every other role with criteria, in the browser.
  const reportScreening = report?.state === 'pending' ? null : report?.s;
  useEffect(() => {
    if (!reportFor || !reportScreening || reportScreening.status !== 'ok') { setOtherRoles(undefined); return undefined; }
    let cancelled = false;
    setOtherRoles(null);
    (async () => {
      const { data } = await getScreeningTexts([reportFor]);
      if (cancelled) return;
      const text = data.get(reportFor) || '';
      const others = jobs.filter((j) => j.id !== jobId && j.status !== 'Closed' && allCriteria[j.id]);
      const scored = text ? scoreAgainstJobs(text, others.map((j) => ({ id: j.id, title: j.title, criteria: allCriteria[j.id] })), { parsed: reportScreening.parsed }) : [];
      const me = candidates.find((c) => c.id === reportFor);
      const email = (me?.candidate_email || '').toLowerCase();
      const phone = (me?.candidate_phone || '').replace(/\D/g, '').slice(-10);
      setOtherRoles(scored.map((o) => ({
        ...o,
        status: jobs.find((j) => j.id === o.job_id)?.status,
        inRole: candidates.some((c) => c.job_posting_id === o.job_id && ((email && (c.candidate_email || '').toLowerCase() === email)
          || (phone && (c.candidate_phone || '').replace(/\D/g, '').slice(-10) === phone))),
      })));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportFor, reportScreening?.screened_at, allCriteria, jobs.length, candidates.length]);

  /** Adds this candidate (same resume, no re-upload) to another role and screens them there. */
  const addToRole = async (targetJobId) => {
    const r = report?.r;
    const target = jobs.find((j) => j.id === targetJobId);
    if (!r || !target) return;
    setBusy(true);
    const { data: referral, error } = await addCandidate(tenant.id, profile.id, {
      job_posting_id: target.id,
      candidate_name: r.candidate_name,
      candidate_email: r.candidate_email || '',
      candidate_phone: r.candidate_phone || '',
      source: ['Referral', 'Careers Page'].includes(r.source) ? 'Direct' : (r.source || 'Direct'),
      notes: `Added from Resume Screening — also a candidate for ${job?.title || 'another role'}`,
      resume_file_path: r.resume_file_path,
    });
    setBusy(false);
    if (error || !referral) return showToast(`Could not add: ${error?.message || 'unknown error'}`, 'error');
    showToast(`${r.candidate_name} added to ${target.title} — screening there now`, 'success');
    runSync(target, allCriteria[target.id], [referral], {});
    setOtherRoles((list) => (list || []).map((o) => (o.job_id === target.id ? { ...o, inRole: true } : o)));
    loadCandidates();
  };
  const criteriaSet = criteriaRow && hasCriteria(criteria);
  const suggested = useMemo(() => (job ? suggestCriteriaFromJob(job) : null), [job]);

  // ── Render ───────────────────────────────────────────────────────────
  return (
    <>
      <Header title="Resume Screening" breadcrumb="Rank each job's candidates by how well their resume fits — then shortlist in one go"
        actions={!setupMissing && baseLoaded && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {canCreateRole && <button className="btn btn-outline" onClick={() => setShowRole(true)}><i className="fas fa-plus" style={{ marginRight: 6 }} />New role</button>}
            {job && <button className="btn btn-outline" onClick={() => setShowUpload(true)}><i className="fas fa-file-arrow-up" style={{ marginRight: 6 }} />Upload Resumes</button>}
            {job && <button className="btn btn-primary" onClick={() => setShowAdd(true)}><i className="fas fa-user-plus" style={{ marginRight: 6 }} />Add Candidate</button>}
          </div>
        )}
      />
      <div className="page-content">
        {!baseLoaded ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}><div className="spinner" style={{ margin: '0 auto 16px' }} />Loading…</div>
        ) : jobs.length === 0 ? (
          <div className="card empty-state">
            <div className="empty-icon"><i className="fas fa-briefcase" /></div>
            <h3>No roles yet</h3>
            <p>Describe the role you are hiring for — title and job description — then upload resumes to screen against it.</p>
            {canCreateRole
              ? <button className="btn btn-primary" onClick={() => setShowRole(true)}><i className="fas fa-plus" style={{ marginRight: 6 }} />New role</button>
              : <button className="btn btn-primary" onClick={() => navigate('/hiring')}>Go to Job Postings</button>}
          </div>
        ) : (
          <>
            <div className="ats-toolbar">
              <select className="form-select" value={jobId} onChange={(e) => chooseJob(e.target.value)} aria-label="Job posting">
                {jobs.map((j) => {
                  const n = candidates.filter((c) => c.job_posting_id === j.id && !TERMINAL_STAGES.includes(c.stage)).length;
                  const lane = queue.lanes.find((l) => l.key === j.id && !l.finished);
                  return <option key={j.id} value={j.id}>{j.title}{j.department ? ` · ${j.department}` : ''} — {n} active{j.status !== 'Open' ? ` (${j.status})` : ''}{lane ? ` · screening ${lane.done}/${lane.total}` : ''}</option>;
                })}
              </select>
              {criteriaRow !== undefined && !setupMissing && (
                <button className="btn btn-outline" onClick={() => setShowCriteria(true)}><i className="fas fa-sliders" style={{ marginRight: 6 }} />Screening Criteria</button>
              )}
            </div>

            {setupMissing && (
              <div className="card ats-criteria-card ats-alert">
                Resume screening needs a one-time database update (migration <code>20261128_7_ats_resume_screening.sql</code>). Ask your CrewCore administrator to apply it.
              </div>
            )}

            {!setupMissing && criteriaRow !== undefined && (criteriaSet ? (
              <div className="card ats-criteria-card">
                <div className="ats-criteria-items">
                  {criteria.must_have.length > 0 && <span><span className="ats-criteria-label">Must have</span>{criteria.must_have.map((s) => <span key={s} className="ats-chip must" style={{ marginRight: 4 }}>{s}</span>)}</span>}
                  {criteria.nice_to_have.length > 0 && <span><span className="ats-criteria-label">Good to have</span>{criteria.nice_to_have.map((s) => <span key={s} className="ats-chip" style={{ marginRight: 4 }}>{s}</span>)}</span>}
                  {(criteria.min_experience !== null || criteria.max_experience !== null) && (
                    <span><span className="ats-criteria-label">Experience</span>
                      {criteria.min_experience !== null && criteria.max_experience !== null ? `${criteria.min_experience}–${criteria.max_experience} yrs` : criteria.min_experience !== null ? `${criteria.min_experience}+ yrs` : `up to ${criteria.max_experience} yrs`}
                    </span>
                  )}
                  {criteria.education !== 'Any' && <span><span className="ats-criteria-label">Education</span>{criteria.education}+</span>}
                  {criteria.locations.length > 0 && <span><span className="ats-criteria-label">Location</span>{criteria.locations.join(', ')}</span>}
                  {Object.values(criteria.knockouts).some(Boolean) && (
                    <span><span className="ats-criteria-label">Must pass</span>
                      {[criteria.knockouts.must_have && 'all must-haves', criteria.knockouts.experience && 'min experience', criteria.knockouts.education && 'min education'].filter(Boolean).join(', ')}
                    </span>
                  )}
                </div>
                <button className="btn btn-outline btn-sm" onClick={() => setShowCriteria(true)}>Edit</button>
              </div>
            ) : (
              <div className="card ats-criteria-card ats-setup">
                <div style={{ flex: 1, minWidth: 220 }}>
                  <strong>Tell the screener what this job needs</strong>
                  <div className="ats-muted" style={{ fontSize: 12, marginTop: 2 }}>
                    {suggested && hasCriteria(suggested)
                      ? `From the job description: ${[...suggested.must_have, ...suggested.nice_to_have].slice(0, 6).join(', ') || 'experience and education'}${suggested.min_experience !== null ? `, ${suggested.min_experience}+ yrs` : ''}. Review it and save to rank candidates.`
                      : 'Add the must-have skills, experience and education. Resumes are already being read; scores appear once you save.'}
                  </div>
                </div>
                <button className="btn btn-primary btn-sm" onClick={() => setShowCriteria(true)}>Set criteria</button>
              </div>
            ))}

            {!setupMissing && (
              <>
                <div className="ats-stats">
                  {STAT_ORDER.filter((k) => counts[k]).map((k) => (
                    <button key={k} type="button" className={`ats-stat ${filters.verdict === k ? 'active' : ''}`} onClick={() => setFilters((f) => ({ ...f, verdict: f.verdict === k ? '' : k }))}>
                      <span className="dot" style={{ background: STAT_COLOR[k] }} /><strong>{counts[k]}</strong>{ROW_STATES[k].label}
                    </button>
                  ))}
                </div>

                {queue.lanes.length > 0 && (
                  <div className="ats-lanes" aria-live="polite">
                    {queue.lanes.map((l) => (
                      <button key={l.key} type="button" className={`ats-lane ${l.key === jobId ? 'current' : ''}`} onClick={() => l.key !== jobId && chooseJob(l.key)}
                        title={l.key === jobId ? 'This role' : 'Open this role'}>
                        {l.finished
                          ? <i className="fas fa-circle-check" style={{ color: 'var(--success)' }} />
                          : <div className="spinner" style={{ width: 12, height: 12, borderWidth: 2 }} />}
                        <span className="ats-lane-name">{l.label}</span>
                        <span>{l.finished ? 'done' : `${l.done} of ${l.total}`}{l.failed ? ` · ${l.failed} failed` : ''}</span>
                        <div className="ats-bar"><span style={{ width: `${Math.round((l.done / Math.max(1, l.total)) * 100)}%` }} /></div>
                      </button>
                    ))}
                  </div>
                )}

                <div className="filter-bar">
                  <input className="form-input" placeholder="Search name, email, phone or skill…" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
                  <select className="form-select" value={filters.stage} onChange={(e) => setFilters({ ...filters, stage: e.target.value })}>
                    <option value="active">Active candidates</option>
                    <option value="Applied">Not yet shortlisted (Applied)</option>
                    <option value="all">All, incl. rejected</option>
                  </select>
                  <select className="form-select" value={filters.verdict} onChange={(e) => setFilters({ ...filters, verdict: e.target.value })}>
                    <option value="">Every match level</option>
                    {[...STAT_ORDER, 'no_criteria'].map((k) => <option key={k} value={k}>{ROW_STATES[k].label}</option>)}
                  </select>
                  <select className="form-select" value={filters.sort} onChange={(e) => setFilters({ ...filters, sort: e.target.value })}>
                    <option value="score">Best match first</option>
                    <option value="hr">HR&apos;s order (rank by hand)</option>
                    <option value="experience">Most experience first</option>
                    <option value="newest">Newest first</option>
                  </select>
                </div>

                {(selectedIds.length > 0 || strongApplied.length > 0) && (
                  <div className="ats-bulk">
                    {selectedIds.length > 0 ? (
                      <>
                        <strong>{selectedIds.length} selected</strong>
                        <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => shortlist(selectedIds)}><i className="fas fa-check" style={{ marginRight: 4 }} />Shortlist</button>
                        {canApproveHere && <button className="btn btn-success btn-sm" disabled={busy} onClick={() => approve(selectedIds)}><i className="fas fa-user-check" style={{ marginRight: 4 }} />Approve → joiner link</button>}
                        <button className="btn btn-outline btn-sm" style={{ color: 'var(--danger)' }} disabled={busy} onClick={() => { setRejectReason(DEFAULT_REJECT); setRejectIds(selectedIds); }}>Reject</button>
                        <button className="ats-link" onClick={() => setSelected(new Set())}>Clear</button>
                      </>
                    ) : (
                      <>
                        <span>{strongApplied.length} strong match{strongApplied.length === 1 ? '' : 'es'} not yet shortlisted.</span>
                        <button className="btn btn-outline btn-sm" onClick={() => setSelected(new Set(strongApplied.map(({ r }) => r.id)))}>Select them</button>
                      </>
                    )}
                  </div>
                )}

                <div className="card">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th style={{ width: 36 }}><input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} disabled={!visible.length} aria-label="Select all" /></th>
                          <th style={{ width: 28 }}>#</th>
                          <th>Candidate</th>
                          <th>Score</th>
                          <th>Must-haves</th>
                          <th>Experience</th>
                          <th>Education</th>
                          <th>Stage</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {jobLoading ? (
                          <tr><td colSpan={9} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}><div className="spinner" style={{ margin: '0 auto 12px' }} />Loading candidates…</td></tr>
                        ) : visible.length === 0 ? (
                          <tr><td colSpan={9} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>
                            {jobCandidates.length === 0 ? 'No candidates for this job yet — use “Upload Resumes” or share the careers page.' : 'No candidates match these filters.'}
                          </td></tr>
                        ) : visible.map(({ r, s, state, score }, i) => {
                          const st = ROW_STATES[state] || ROW_STATES.no_criteria;
                          const must = s?.result?.must || [];
                          const missing = must.filter((m) => !m.matched).map((m) => m.label);
                          const years = s?.parsed?.experience?.years;
                          return (
                            <tr key={r.id}>
                              <td><input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.candidate_name}`} /></td>
                              <td className="ats-rank">
                                {filters.sort === 'hr' ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                                    <button type="button" className="ats-link" title="Move up" disabled={i === 0} onClick={() => moveCandidate(r, 'up')} aria-label={`Move ${r.candidate_name} up`}><i className="fas fa-chevron-up" /></button>
                                    <span title={r.hr_rank ? 'Your rank' : 'Not ranked yet — in score order'} style={{ fontWeight: r.hr_rank ? 700 : 400 }}>{i + 1}</span>
                                    <button type="button" className="ats-link" title="Move down" disabled={i === visible.length - 1} onClick={() => moveCandidate(r, 'down')} aria-label={`Move ${r.candidate_name} down`}><i className="fas fa-chevron-down" /></button>
                                  </div>
                                ) : filters.sort === 'score' && score !== null ? i + 1 : ''}
                              </td>
                              <td>
                                <button type="button" className="ats-link" style={{ fontSize: 13, color: 'var(--text)' }} onClick={() => setReportFor(r.id)}>{r.candidate_name}</button>
                                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{[r.candidate_email, r.candidate_phone].filter(Boolean).join(' · ') || '—'}</div>
                                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{r.source || 'Referral'} · {fmt.date(r.created_at)}</div>
                              </td>
                              <td>
                                {score !== null ? (
                                  <div className="ats-score-cell">
                                    <span className="num">{score}</span>
                                    <div className={`ats-bar ${state}`}><span style={{ width: `${score}%` }} /></div>
                                  </div>
                                ) : null}
                                <span className={`badge ${st.badge}`} style={{ fontSize: 10 }} title={st.hint}>{st.label}</span>
                              </td>
                              <td style={{ fontSize: 12 }}>
                                {must.length ? (
                                  <>
                                    <strong>{must.length - missing.length}</strong>/{must.length}
                                    {missing.length > 0 && <div className="ats-missing" title={missing.join(', ')}>Missing: {missing.slice(0, 3).join(', ')}{missing.length > 3 ? ` +${missing.length - 3}` : ''}</div>}
                                  </>
                                ) : <span className="ats-muted">—</span>}
                              </td>
                              <td style={{ fontSize: 12 }}>{years !== null && years !== undefined ? `${years} yrs` : <span className="ats-muted">—</span>}</td>
                              <td style={{ fontSize: 12 }}>{s?.parsed?.education?.level || <span className="ats-muted">—</span>}</td>
                              <td>
                                <span className={`badge ${r.stage === 'Rejected' ? 'badge-danger' : r.stage === 'Applied' ? 'badge-secondary' : 'badge-info'}`} style={{ fontSize: 10 }}>{r.stage}</span>
                                {r.joining_invite_id && <div><span className="badge badge-success" style={{ fontSize: 10, marginTop: 2 }} title="Approved — joiner link sent">Joiner link</span></div>}
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                {state === 'no_resume' ? (
                                  <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => startAttach(r)}><i className="fas fa-paperclip" style={{ marginRight: 4 }} />Attach</button>
                                ) : (
                                  <button className="btn btn-outline btn-sm" onClick={() => setReportFor(r.id)}>Report</button>
                                )}
                                {r.stage === 'Applied' && state !== 'no_resume' && (
                                  <button className="btn btn-outline btn-sm" style={{ marginLeft: 6 }} disabled={busy} title="Shortlist" onClick={() => shortlist([r.id])}><i className="fas fa-check" /></button>
                                )}
                                {canApproveHere && canApprove(r).ok && (
                                  <button className="btn btn-outline btn-sm" style={{ marginLeft: 6, color: 'var(--success)' }} disabled={busy} title="Approve — create the joiner link" onClick={() => approve([r.id])}><i className="fas fa-user-check" /></button>
                                )}
                                {!TERMINAL_STAGES.includes(r.stage) && (
                                  <button className="btn btn-outline btn-sm" style={{ marginLeft: 6, color: 'var(--danger)' }} disabled={busy} title="Reject" onClick={() => { setRejectReason(DEFAULT_REJECT); setRejectIds([r.id]); }}><i className="fas fa-times" /></button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
                <p className="ats-muted" style={{ fontSize: 11, marginTop: 10 }}>
                  Scores are a guide for sorting, not a decision — they only see what is written on the resume. Open the report to see why, and check “Can't read” files by hand.
                </p>
              </>
            )}
          </>
        )}
      </div>

      <input ref={attachInput} type="file" accept={RESUME_ACCEPT} style={{ display: 'none' }} onChange={onAttachFile} />

      <AtsCriteriaModal show={showCriteria} onClose={() => setShowCriteria(false)} job={job}
        criteria={criteriaSet ? criteria : suggested || criteria} isNew={!criteriaSet}
        onSave={handleSaveCriteria} saving={savingCriteria} aiOn={aiOn} />

      <AtsReportModal show={!!report} onClose={closeReport} referral={report?.r} screening={report?.state === 'pending' ? null : report?.s} criteria={criteria}
        busy={busy}
        onOpenResume={() => report && openResume(report.r.resume_file_path)}
        onRescreen={() => report && rescreenOne(report.r)}
        onShortlist={() => report && shortlist([report.r.id])}
        onApprove={canApproveHere && report && canApprove(report.r).ok ? () => { closeReport(); approve([report.r.id]); } : null}
        onReject={() => { if (report) { setRejectReason(DEFAULT_REJECT); setRejectIds([report.r.id]); } }}
        onOpenPipeline={() => report && navigate(`/recruitment-pipeline?candidate=${report.r.id}`)}
        otherRoles={otherRoles} onAddToRole={addToRole} />

      <AtsBulkUploadModal show={showUpload} onClose={() => setShowUpload(false)} tenantId={tenant?.id} profileId={profile?.id}
        job={job} jobs={jobs} candidates={candidates} useAi={aiOn}
        criteriaByJob={{ ...allCriteria, ...(job && criteriaSet ? { [job.id]: criteria } : {}) }} />

      <AddCandidateModal show={showAdd} onClose={() => setShowAdd(false)} tenantId={tenant?.id} profileId={profile?.id}
        jobs={jobs} candidates={candidates} defaultJobId={jobId} useAi={aiOn}
        onAdded={({ referral, screening, job: forJob }) => {
          // The new candidate's report opens once they have loaded (same as the Pipeline's deep link).
          setShowAdd(false);
          if (screening && forJob.id === jobIdRef.current) setScreenings((m) => ({ ...m, [referral.id]: screening }));
          if (forJob.id !== jobIdRef.current) setJobId(forJob.id);
          setParams({ job: forJob.id, candidate: referral.id }, { replace: true });
          loadCandidates();
        }} />

      <ApproveCandidateModal targets={approving} tenant={tenant} profile={profile}
        onClose={() => setApproving([])}
        onDone={() => { setSelected(new Set()); loadCandidates(); }} />

      <AtsRoleModal show={showRole} onClose={() => setShowRole(false)} tenantId={tenant?.id} profileId={profile?.id} onCreated={onRoleCreated} />

      <Modal show={!!rejectIds} onClose={() => setRejectIds(null)} title={`Reject ${rejectIds?.length || 0} candidate${rejectIds?.length === 1 ? '' : 's'}`} width="480px"
        footer={<>
          <button className="btn btn-outline" onClick={() => setRejectIds(null)}>Cancel</button>
          <button className="btn btn-danger" disabled={busy} onClick={confirmReject}>{busy ? 'Rejecting…' : 'Reject'}</button>
        </>}
      >
        <div className="form-group">
          <label className="form-label">Reason (saved on each candidate)</label>
          <textarea className="form-input" rows={3} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
        </div>
        <div className="form-hint">They move to the “Rejected” stage in the Recruitment Pipeline. HR is notified as usual.</div>
      </Modal>
    </>
  );
}
