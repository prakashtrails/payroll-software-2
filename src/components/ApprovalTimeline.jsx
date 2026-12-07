import { STEP_STATUS } from '@/lib/workflow';

const fmtWhen = (iso) => (iso
  ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true })
  : '');

/**
 * The approval route of one request (a wf_list instance): every step, who it
 * is with or who decided it, when, and their comment.
 */
export default function ApprovalTimeline({ workflow }) {
  if (!workflow) return null;
  const steps = workflow.steps || [];
  return (
    <div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
        Approval route v{workflow.version_no}
        {workflow.status === 'closed' && ' · decided outside the workflow'}
        {workflow.status === 'cancelled' && ' · request withdrawn'}
      </div>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {steps.map((s, i) => {
          const st = STEP_STATUS[s.status] || STEP_STATUS.waiting;
          const last = i === steps.length - 1;
          return (
            <li key={s.step_order} style={{ display: 'flex', gap: 10, position: 'relative', paddingBottom: last ? 0 : 14 }}>
              {!last && (
                <span style={{ position: 'absolute', left: 7, top: 18, bottom: 0, width: 2, background: 'var(--border-color, #e5e7eb)' }} />
              )}
              <i className={`fas ${st.icon}`} style={{ color: st.color, fontSize: 16, width: 16, marginTop: 2, background: 'var(--card-bg, #fff)', zIndex: 1 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {s.name} <span style={{ fontWeight: 400, fontSize: 12, color: st.color }}>· {st.label}</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {s.acted_by_name
                    ? <>{s.status === 'rejected' ? 'Rejected' : 'Approved'} by {s.acted_by_name} · {fmtWhen(s.acted_at)}</>
                    : (s.approvers || []).length > 0 && s.status !== 'skipped'
                      ? <>With {(s.approvers || []).filter(Boolean).join(', ')}</>
                      : null}
                </div>
                {s.comment && (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic', marginTop: 2 }}>“{s.comment}”</div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
