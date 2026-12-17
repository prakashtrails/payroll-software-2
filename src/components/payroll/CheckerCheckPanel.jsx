import { useEffect, useRef, useState } from 'react';
import { fmt } from '@/lib/helpers';

// A list gets a search box past this many employees.
const SEARCH_FROM = 12;
const TONE = {
  bad: { color: 'var(--danger)', icon: 'fa-times-circle' },
  warn: { color: 'var(--warning)', icon: 'fa-exclamation-triangle' },
  info: { color: 'var(--primary)', icon: 'fa-info-circle' },
  ok: { color: 'var(--success)', icon: 'fa-check-circle' },
};
const when = (t) => (t ? new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

/** Ticked by HR as checked. */
export const isChecked = (row) => !!row?.checked_by;

/** The count changed after the tick (new employees came under it, or some were fixed). */
export function signoffDrift(row, count) {
  const at = row?.checked_by ? row.checked_count : null;
  return at == null || Number(at) === Number(count) ? null : Number(at);
}

/**
 * One check of the Salary Sheet review's checker panel, opened: the
 * employees under it (with Details / payslip to correct them) and its
 * checkpoint — the employee HR assigns to review it, and HR's tick once it
 * is checked. Names and times are stamped by the database (20261212_1).
 */
export default function CheckerCheckPanel({
  item, people, signoff, me, canSign, unavailable, onSave, onClose,
  canEdit, onDetails, onViewSlip, sheetFiltered, reviewers = [],
}) {
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(null); // 'assign' | 'tick' while saving
  const ref = useRef(null);

  useEffect(() => { setSearch(''); }, [item.id]);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [item.id]);

  const tone = TONE[item.tone] || TONE.info;
  const q = search.trim().toLowerCase();
  const rows = q ? people.filter((p) => `${p.code} ${p.name} ${p.outlet} ${p.issue}`.toLowerCase().includes(q)) : people;
  const hasMoney = people.some((p) => p.amount != null);
  const hasOutlet = people.some((p) => p.outlet);
  const hasCode = people.some((p) => p.code);

  const checked = isChecked(signoff);
  const drift = signoffDrift(signoff, item.count);
  const locked = unavailable || !canSign;
  // The assigned reviewer stays in the list even if they are not on this month's sheet.
  const options = signoff?.assigned_to && !reviewers.some((r) => r.id === signoff.assigned_to)
    ? [{ id: signoff.assigned_to, label: signoff.assigned_name || 'Assigned reviewer' }, ...reviewers]
    : reviewers;

  const send = async (step, patch) => {
    if (busy) return;
    setBusy(step);
    try { await onSave(item.id, patch, signoff?.id || null); } finally { setBusy(null); }
  };
  const assign = (id) => send('assign', { assigned_to: id || null });
  const tick = (on) => send('tick', on ? { checked_by: me.id, checked_count: item.count } : { checked_by: null });

  return (
    <div ref={ref} className={`srv-list tone-${item.tone || 'info'}`} role="region" aria-label={`${item.title} — employees and checkpoint`}>
      <div className="srv-list-head">
        <div style={{ minWidth: 0, flex: '1 1 320px' }}>
          <div className="srv-list-title"><i className={`fas ${tone.icon}`} style={{ color: tone.color }} /> {item.title}</div>
          <div className="srv-list-detail">{item.detail}</div>
        </div>
        <div className="srv-list-tools">
          {people.length > SEARCH_FROM && (
            <input className="form-input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a name, code or outlet"
              aria-label="Find in this list" style={{ width: 210, padding: '4px 8px', fontSize: 12 }} />
          )}
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose} aria-label="Close">
            <i className="fas fa-times" /> Close
          </button>
        </div>
      </div>

      <div className="srv-check-body">
        <div className="srv-people">
          {people.length === 0 ? (
            <div className="srv-people-empty">No employee is listed for this check — it is about the sheet as a whole. Read the line above, then sign it off.</div>
          ) : (
            <>
              <div className="srv-people-wrap">
                <table className="srv-people-table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>#</th>
                      {hasCode && <th>Code</th>}
                      <th>Employee</th>
                      {hasOutlet && <th>Outlet</th>}
                      <th>What to check</th>
                      {hasMoney && <th className="num">{item.amountLabel || 'Net pay'}</th>}
                      {(canEdit || people.some((p) => p.slip)) && <th aria-label="Open" />}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((p, i) => (
                      <tr key={`${p.id || p.name}-${i}`}>
                        <td className="srv-idx">{i + 1}</td>
                        {hasCode && <td className="num">{p.code || '—'}</td>}
                        <td>
                          <span className="srv-emp-name">{p.name}</span>
                          {p.leaver && <span className="srv-tag is-bad">Inactive</span>}
                        </td>
                        {hasOutlet && <td>{p.outlet || '—'}</td>}
                        <td className="srv-issue">{p.issue || '—'}</td>
                        {hasMoney && <td className="num">{p.amount == null ? '—' : fmt(p.amount)}</td>}
                        {(canEdit || people.some((x) => x.slip)) && (
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {p.slip ? (
                              <button type="button" className="btn btn-outline btn-sm" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => onViewSlip(p.slip)} title="View payslip">
                                <i className="fas fa-eye" /> Payslip
                              </button>
                            ) : canEdit && p.id ? (
                              <button type="button" className="btn btn-outline btn-sm" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => onDetails(p.id)}
                                title="Arrear / incentive, advance, retention, PF / ESIC, TDS">
                                <i className="fas fa-edit" /> Details
                              </button>
                            ) : null}
                          </td>
                        )}
                      </tr>
                    ))}
                    {rows.length === 0 && (
                      <tr><td colSpan={7} className="srv-people-empty">No one in this list matches “{search.trim()}”.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="srv-people-foot">
                {q ? `${rows.length} of ${people.length}` : people.length} listed
                {item.peopleNote ? ` · ${item.peopleNote}` : ''}
                {sheetFiltered ? ' · the salary sheet below shows only these employees' : ''}
              </div>
            </>
          )}
        </div>

        <aside className="srv-signoff" aria-label="Checkpoint">
          <div className="srv-signoff-head">
            <strong>Checkpoint</strong>
            <span className={`srv-tag ${checked ? 'is-ok' : ''}`}>{checked ? 'Checked' : 'Not checked'}</span>
          </div>
          {unavailable && (
            <div className="srv-signoff-note is-warn">
              <i className="fas fa-database" /> Checkpoints are not set up on the database yet (update 20261212_1). They switch on once it is applied.
            </div>
          )}
          {!unavailable && !canSign && <div className="srv-signoff-note">Only HR, the admin and management assign and tick these. You can read them.</div>}

          <label className="srv-field">
            <span className="srv-field-label">Reviewer</span>
            <select className="form-input" value={signoff?.assigned_to || ''} disabled={locked || !!busy} onChange={(e) => assign(e.target.value)}
              aria-label="Employee who reviews this check">
              <option value="">— Assign an employee to review —</option>
              {options.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
            {signoff?.assigned_to && (
              <span className="srv-step-who">Assigned {when(signoff.assigned_at)}{busy === 'assign' ? ' · saving…' : ''}</span>
            )}
          </label>

          <label className={`srv-tick srv-tick-big${locked ? ' is-off' : ''}${checked ? ' is-on' : ''}`}>
            <input type="checkbox" checked={checked} disabled={locked || !!busy} onChange={(e) => tick(e.target.checked)} />
            <span>
              {busy === 'tick' ? 'Saving…' : checked ? 'Checked' : 'Mark as checked'}
              {checked && <span className="srv-step-who" style={{ display: 'block' }}>{signoff.checked_name || 'Unknown'} · {when(signoff.checked_at)}</span>}
            </span>
          </label>
          {drift != null && (
            <div className="srv-signoff-note is-warn">
              <i className="fas fa-exclamation-triangle" /> Ticked when it was {drift}; it is {item.count} now — check the change.
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
