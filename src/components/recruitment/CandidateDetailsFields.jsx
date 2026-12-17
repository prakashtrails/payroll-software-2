import { GENDERS, MARITAL_STATUSES } from '@/lib/ats/candidateDetails';

// The candidate's essentials (referrals.candidate_details, 20261216_1): name
// split into first / middle / surname, father's name, personal details,
// education rows and current job. Fields filled from the resume are tinted
// until HR edits them, so she knows what to check.

const FILLED = { background: 'var(--primary-light)' };
const BLANK_ROW = { qualification: '', institute: '', board: '', year: '', score: '' };

export default function CandidateDetailsFields({ value, onChange, filled = new Set(), compact = false }) {
  const d = value || {};
  const set = (k) => (e) => onChange({ ...d, [k]: e.target.value }, k);
  const style = (k) => (filled.has(k) ? FILLED : undefined);
  const edu = d.education || [];
  const setRow = (i, k, v) => onChange({ ...d, education: edu.map((r, j) => (j === i ? { ...r, [k]: v } : r)) }, 'education');
  const input = (k, label, props = {}) => (
    <div className="form-group">
      <label className="form-label">{label}</label>
      <input className="form-input" value={d[k] || ''} onChange={set(k)} style={style(k)} {...props} />
    </div>
  );
  const select = (k, label, options) => (
    <div className="form-group">
      <label className="form-label">{label}</label>
      <select className="form-select" value={d[k] || ''} onChange={set(k)} style={style(k)}>
        <option value="">—</option>
        {options.map((o) => <option key={o}>{o}</option>)}
      </select>
    </div>
  );

  return (
    <>
      <div className="form-row">
        {input('first_name', 'First name *', { maxLength: 60 })}
        {input('middle_name', 'Middle name', { maxLength: 60 })}
        {input('last_name', 'Surname *', { maxLength: 60 })}
      </div>
      <div className="form-row">
        {input('father_name', "Father's name", { maxLength: 100 })}
        {input('date_of_birth', 'Date of birth', { type: 'date' })}
      </div>
      <div className="form-row">
        {select('gender', 'Gender', GENDERS)}
        {select('marital_status', 'Marital status', MARITAL_STATUSES)}
        {input('alt_phone', 'Alternate phone', { inputMode: 'tel', maxLength: 15 })}
      </div>
      {!compact && (
        <>
          {input('address', 'Address', { maxLength: 300 })}
          <div className="form-row">
            {input('city', 'City', { maxLength: 60 })}
            {input('state', 'State', { maxLength: 60 })}
            {input('pincode', 'PIN code', { inputMode: 'numeric', maxLength: 6 })}
          </div>
        </>
      )}

      <div className="form-group">
        <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Education</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => onChange({ ...d, education: [...edu, { ...BLANK_ROW }] }, 'education')} disabled={edu.length >= 8}>
            <i className="fas fa-plus" style={{ marginRight: 4 }} />Add row
          </button>
        </label>
        {edu.length === 0 ? (
          <div className="form-hint">No education found on the resume — add the rows by hand.</div>
        ) : (
          <div className="table-wrap">
            <table style={{ fontSize: 12 }}>
              <thead><tr><th>Degree / class</th><th>College / school</th><th>Board / university</th><th style={{ width: 70 }}>Year</th><th style={{ width: 80 }}>Marks</th><th /></tr></thead>
              <tbody>
                {edu.map((row, i) => (
                  <tr key={i} style={filled.has('education') ? FILLED : undefined}>
                    {['qualification', 'institute', 'board', 'year', 'score'].map((k) => (
                      <td key={k} style={{ padding: 4 }}>
                        <input className="form-input" style={{ fontSize: 12, padding: '4px 6px' }} value={row[k] || ''} maxLength={k === 'institute' ? 120 : 80}
                          inputMode={k === 'year' ? 'numeric' : undefined} onChange={(e) => setRow(i, k, e.target.value)} />
                      </td>
                    ))}
                    <td style={{ padding: 4 }}>
                      <button type="button" className="btn btn-outline btn-icon btn-sm" title="Remove row" style={{ color: 'var(--danger)' }}
                        onClick={() => onChange({ ...d, education: edu.filter((_, j) => j !== i) }, 'education')}><i className="fas fa-times" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="form-row">
        {input('experience_years', 'Experience (years)', { inputMode: 'decimal', maxLength: 5 })}
        {input('current_company', 'Current company', { maxLength: 120 })}
        {input('current_designation', 'Current designation', { maxLength: 80 })}
      </div>
      <div className="form-row">
        {input('current_ctc', 'Current CTC', { placeholder: 'e.g. 3.2 LPA', maxLength: 30 })}
        {input('expected_ctc', 'Expected CTC', { maxLength: 30 })}
        {input('notice_period', 'Notice period', { placeholder: 'e.g. 30 days', maxLength: 30 })}
      </div>
      {!compact && (
        <div className="form-row">
          {input('languages', 'Languages', { maxLength: 120 })}
          {input('linkedin', 'LinkedIn', { maxLength: 150 })}
        </div>
      )}
    </>
  );
}
