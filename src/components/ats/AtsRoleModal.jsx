import { useEffect, useState } from 'react';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import { JOB_TYPES, createJobPosting } from '@/services/hiringService';

const EMPTY = { title: '', department: '', location: '', experience_required: '', employment_type: 'Full-time', openings: 1, description: '', publish: false };

/**
 * Describe a role and start screening for it, without leaving Resume
 * Screening: saves a job posting (On Hold unless "publish" is ticked, so it
 * stays off the job board and careers page until HR wants it there) and
 * hands it back so the page can open its criteria, pre-filled from the text.
 */
export default function AtsRoleModal({ show, onClose, tenantId, profileId, onCreated }) {
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (show) setForm(EMPTY); }, [show]);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const save = async () => {
    const title = form.title.trim();
    const description = form.description.trim();
    if (!title) return showToast('Give the role a title', 'error');
    if (description.length < 20) return showToast('Paste or write the job description — the screener reads the requirements from it', 'error');
    setSaving(true);
    const { data, error } = await createJobPosting({
      tenant_id: tenantId,
      created_by: profileId,
      title,
      department: form.department.trim(),
      location: form.location.trim(),
      experience_required: form.experience_required.trim(),
      employment_type: form.employment_type,
      openings: Math.max(1, Number(form.openings) || 1),
      description,
      status: form.publish ? 'Open' : 'On Hold',
    });
    setSaving(false);
    if (error || !data) return showToast(`Could not save the role: ${error?.message || 'unknown error'}`, 'error');
    onCreated?.(data);
  };

  return (
    <Modal show={show} onClose={onClose} title="New role to screen for" width="620px"
      footer={<>
        <button className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save role & set criteria'}</button>
      </>}
    >
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Job title *</label>
          <input className="form-input" value={form.title} maxLength={120} placeholder="e.g. Accountant" onChange={(e) => set({ title: e.target.value })} />
        </div>
        <div className="form-group">
          <label className="form-label">Department</label>
          <input className="form-input" value={form.department} onChange={(e) => set({ department: e.target.value })} />
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Location</label>
          <input className="form-input" value={form.location} placeholder="e.g. Jaipur" onChange={(e) => set({ location: e.target.value })} />
        </div>
        <div className="form-group">
          <label className="form-label">Experience</label>
          <input className="form-input" value={form.experience_required} placeholder="e.g. 2-4 years, Fresher" onChange={(e) => set({ experience_required: e.target.value })} />
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Type</label>
          <select className="form-select" value={form.employment_type} onChange={(e) => set({ employment_type: e.target.value })}>
            {JOB_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">Openings</label>
          <input className="form-input" type="number" min="1" value={form.openings} onChange={(e) => set({ openings: e.target.value })} />
        </div>
      </div>
      <div className="form-group">
        <label className="form-label">Job description *</label>
        <textarea className="form-input" rows={8} value={form.description} onChange={(e) => set({ description: e.target.value })}
          placeholder={'Paste the full JD. Lines under "Requirements", "Skills required", "Qualifications" etc. become the must-have skills.'} />
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
        <input type="checkbox" checked={form.publish} onChange={(e) => set({ publish: e.target.checked })} />
        Also publish it on the job board and careers page (otherwise it is saved On Hold, for screening only)
      </label>
    </Modal>
  );
}
