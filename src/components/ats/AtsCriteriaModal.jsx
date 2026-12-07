import { useEffect, useState } from 'react';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import ChipInput from './ChipInput';
import { SKILL_NAMES } from '@/lib/ats/skillLibrary';
import {
  EDUCATION_LEVELS, DEFAULT_WEIGHTS, WEIGHT_LABELS, normalizeCriteria, suggestCriteriaFromJob, suggestCriteriaFromText, hasCriteria,
} from '@/lib/ats/atsEngine';
import { aiReadJob } from '@/services/atsService';

const toInput = (n) => (n === null || n === undefined ? '' : String(n));
const union = (a, b) => [...new Map([...a, ...b].map((s) => [s.toLowerCase(), s])).values()];

/** Keeps HR's own rule choices when the "what the job needs" part is refilled. */
const keepRules = (d, s) => normalizeCriteria({ ...d, ...s, knockouts: d.knockouts, shortlist_score: d.shortlist_score, weights: d.weights });

/** Screening criteria for one job: what a good resume for it contains, and how much each part counts. */
export default function AtsCriteriaModal({ show, onClose, job, criteria, isNew, onSave, saving, aiOn = false }) {
  const [draft, setDraft] = useState(() => normalizeCriteria(criteria));
  const [showWeights, setShowWeights] = useState(false);
  const [showPaste, setShowPaste] = useState(false);
  const [jdText, setJdText] = useState('');
  const [aiBusy, setAiBusy] = useState(false);

  useEffect(() => {
    if (show) {
      const c = normalizeCriteria(criteria);
      setDraft(c.role_title ? c : { ...c, role_title: job?.title || '' });
      setShowWeights(false);
      setShowPaste(false);
      setJdText('');
    }
  }, [show, criteria, job]);

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const fillFromJob = () => setDraft((d) => keepRules(d, { ...suggestCriteriaFromJob(job), role_title: d.role_title || job?.title || '' }));
  const fillFromText = () => {
    if (!jdText.trim()) return showToast('Paste the job description first', 'error');
    const s = suggestCriteriaFromText(jdText, draft.role_title || job?.title || '');
    if (!hasCriteria(s)) return showToast('No skills, experience or education found in that text — add them by hand', 'error');
    setDraft((d) => keepRules(d, s));
    showToast('Criteria filled from the description — check them before saving', 'success');
  };

  // AI reads the pasted text (or the posting) and its answer is merged with the rules' reading.
  const fillWithAi = async () => {
    const text = jdText.trim() || [job?.description, job?.responsibilities, job?.requirements, job?.experience_required && `Experience: ${job.experience_required}`, job?.location && `Location: ${job.location}`].filter(Boolean).join('\n');
    if (!text.trim()) return showToast('Paste the job description first', 'error');
    setAiBusy(true);
    const { data, error } = await aiReadJob(text, draft.role_title || job?.title || '');
    setAiBusy(false);
    if (error || !data) return showToast(`AI could not read it: ${error || 'no answer'}`, 'error');
    const rules = jdText.trim() ? suggestCriteriaFromText(jdText, draft.role_title || job?.title || '') : suggestCriteriaFromJob(job);
    setDraft((d) => keepRules(d, {
      role_title: d.role_title || data.role_title || job?.title || '',
      must_have: union(data.must_have || [], rules.must_have).slice(0, 12),
      nice_to_have: union(data.nice_to_have || [], rules.nice_to_have).filter((x) => !(data.must_have || []).some((m) => m.toLowerCase() === x.toLowerCase())).slice(0, 12),
      min_experience: data.min_experience ?? rules.min_experience,
      max_experience: data.max_experience ?? rules.max_experience,
      education: data.education && data.education !== 'Any' ? data.education : rules.education,
      locations: data.locations?.length ? data.locations : rules.locations,
    }));
    showToast('Criteria filled by AI — check them before saving', 'success');
  };

  const totalWeight = Object.values(draft.weights).reduce((t, w) => t + (Number(w) || 0), 0);
  const ready = hasCriteria(draft);

  return (
    <Modal show={show} onClose={onClose} title={`Screening criteria — ${job?.title || ''}`} width="660px"
      footer={<>
        <button className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={saving || !ready} onClick={() => onSave(normalizeCriteria(draft))}>
          {saving ? 'Saving…' : 'Save & rank candidates'}
        </button>
      </>}
    >
      <div className="ats-criteria-intro">
        <div>
          {isNew
            ? 'Describe the role first: filled in from the job description — check it, then save to rank every candidate for this role.'
            : 'Every candidate for this role is re-scored when you save.'}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-outline btn-sm" onClick={fillFromJob}>
            <i className="fas fa-wand-magic-sparkles" style={{ marginRight: 6 }} />From the job posting
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setShowPaste((v) => !v)}>
            <i className="fas fa-paste" style={{ marginRight: 6 }} />Paste a job description
          </button>
        </div>
      </div>

      {showPaste && (
        <div className="form-group">
          <label className="form-label">Job description</label>
          <textarea className="form-input" rows={7} value={jdText} onChange={(e) => setJdText(e.target.value)}
            placeholder={'Paste the full JD — a Naukri / LinkedIn ad, the client\'s brief, a WhatsApp message.\nRequirement lines become must-haves; "Experience: 2-4 years" and "Location: Jaipur" lines fill their fields.'} />
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={fillFromText}>Read description</button>
            {aiOn && (
              <button type="button" className="btn btn-outline btn-sm" disabled={aiBusy} onClick={fillWithAi}>
                <i className={`fas ${aiBusy ? 'fa-spinner fa-spin' : 'fa-robot'}`} style={{ marginRight: 6 }} />{aiBusy ? 'Reading…' : 'Read with AI'}
              </button>
            )}
          </div>
        </div>
      )}
      {!showPaste && aiOn && (
        <div style={{ marginBottom: 12 }}>
          <button type="button" className="ats-link" disabled={aiBusy} onClick={fillWithAi}>
            <i className={`fas ${aiBusy ? 'fa-spinner fa-spin' : 'fa-robot'}`} style={{ marginRight: 6 }} />{aiBusy ? 'AI is reading the job posting…' : 'Let AI read the job posting'}
          </button>
        </div>
      )}

      <div className="form-group">
        <label className="form-label">Job title to look for</label>
        <input className="form-input" value={draft.role_title} maxLength={120} placeholder="e.g. Accountant"
          onChange={(e) => set({ role_title: e.target.value })} />
        <div className="form-hint">The title in the resume's headline = full marks, mentioned elsewhere = part marks. Leave empty to skip this check.</div>
      </div>

      <div className="form-group">
        <label className="form-label">Must-have skills</label>
        <ChipInput value={draft.must_have} onChange={(v) => set({ must_have: v })} suggestions={SKILL_NAMES} placeholder="e.g. Tally, GST, Customer Handling" />
        <div className="form-hint">Synonyms count — "Excel" also finds MS-Excel, Advanced Excel, VLOOKUP. Use <code>|</code> for either-or: <code>Tally | Busy</code>.</div>
      </div>
      <div className="form-group">
        <label className="form-label">Good-to-have skills</label>
        <ChipInput value={draft.nice_to_have} onChange={(v) => set({ nice_to_have: v })} suggestions={SKILL_NAMES} placeholder="Adds to the score, never rules anyone out" />
      </div>

      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Experience (years)</label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input className="form-input" type="number" min="0" max="45" step="0.5" placeholder="Min" value={toInput(draft.min_experience)}
              onChange={(e) => set({ min_experience: e.target.value === '' ? null : Number(e.target.value) })} />
            <span style={{ color: 'var(--text-muted)' }}>to</span>
            <input className="form-input" type="number" min="0" max="45" step="0.5" placeholder="Max" value={toInput(draft.max_experience)}
              onChange={(e) => set({ max_experience: e.target.value === '' ? null : Number(e.target.value) })} />
          </div>
          <div className="form-hint">Leave Max empty for "or more". 0 = freshers welcome.</div>
        </div>
        <div className="form-group">
          <label className="form-label">Minimum education</label>
          <select className="form-select" value={draft.education} onChange={(e) => set({ education: e.target.value })}>
            {EDUCATION_LEVELS.map((l) => <option key={l} value={l}>{l === 'Any' ? 'Any / not needed' : l}</option>)}
          </select>
        </div>
      </div>

      <div className="form-group">
        <label className="form-label">Location</label>
        <ChipInput value={draft.locations} onChange={(v) => set({ locations: v })} placeholder="e.g. Jaipur" max={10} />
        <div className="form-hint">Candidates who mention the city score higher; "willing to relocate" gets part marks.</div>
      </div>

      <div className="form-group">
        <label className="form-label">Must-pass rules</label>
        <div className="ats-rule-list">
          <label><input type="checkbox" checked={draft.knockouts.must_have} disabled={!draft.must_have.length}
            onChange={(e) => set({ knockouts: { ...draft.knockouts, must_have: e.target.checked } })} /> Missing any must-have skill = <b>Not a match</b></label>
          <label><input type="checkbox" checked={draft.knockouts.experience} disabled={draft.min_experience === null}
            onChange={(e) => set({ knockouts: { ...draft.knockouts, experience: e.target.checked } })} /> Below minimum experience = <b>Not a match</b></label>
          <label><input type="checkbox" checked={draft.knockouts.education} disabled={draft.education === 'Any'}
            onChange={(e) => set({ knockouts: { ...draft.knockouts, education: e.target.checked } })} /> Below minimum education = <b>Not a match</b></label>
        </div>
        <div className="form-hint">Off by default: such candidates just score lower. When a resume doesn't say, it is never ruled out — it is flagged for you to check.</div>
      </div>

      <div className="form-group">
        <label className="form-label">Strong match from score</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <input type="range" min="40" max="95" step="5" value={draft.shortlist_score} style={{ flex: 1 }}
            onChange={(e) => set({ shortlist_score: Number(e.target.value) })} />
          <strong style={{ width: 40, textAlign: 'right' }}>{draft.shortlist_score}</strong>
        </div>
        <div className="form-hint">{draft.shortlist_score}+ = Strong match, {Math.max(0, draft.shortlist_score - 20)}–{draft.shortlist_score - 1} = Possible match, below = Weak match.</div>
      </div>

      <button type="button" className="ats-link" style={{ padding: 0 }} onClick={() => setShowWeights((v) => !v)}>
        <i className={`fas fa-chevron-${showWeights ? 'down' : 'right'}`} style={{ marginRight: 6 }} />How much each part counts
      </button>
      {showWeights && (
        <div className="ats-weights">
          {Object.keys(DEFAULT_WEIGHTS).map((k) => (
            <label key={k}>
              <span>{WEIGHT_LABELS[k]}</span>
              <input className="form-input" type="number" min="0" max="100" value={draft.weights[k]}
                onChange={(e) => set({ weights: { ...draft.weights, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } })} />
            </label>
          ))}
          <div className="form-hint" style={{ gridColumn: '1 / -1' }}>
            Parts with nothing set are left out and the rest scaled to 100. Total now: {totalWeight}.
            <button type="button" className="ats-link" onClick={() => set({ weights: { ...DEFAULT_WEIGHTS } })}>Reset</button>
          </div>
        </div>
      )}
      {!ready && <div className="form-hint" style={{ color: 'var(--danger)', marginTop: 12 }}>Add at least one skill, experience, education or location to score against.</div>}
    </Modal>
  );
}
