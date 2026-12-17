import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Header from '@/components/Header';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import LetterSheet, { printLetter } from '@/components/hrLetters/LetterSheet';
import { LetterDownloadButtons } from '@/components/hrLetters/LetterDownload';
import { useAuth } from '@/context/AuthContext';
import { listMyLetters, markLetter } from '@/services/hrLetterService';
import { LETTER_TYPES, letterIcon } from '@/lib/hrLetters';

const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

/** The employee's own Attendance Warning / PIP letters from HR (20261207_1). */
export default function MyLettersPage() {
  const { profile } = useAuth();
  const [params, setParams] = useSearchParams();
  const [letters, setLetters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(null);
  const [acking, setAcking] = useState(false);

  const load = useCallback(async () => {
    if (!profile?.id) return;
    setLoading(true);
    const { data, error } = await listMyLetters(profile.id);
    if (error) showToast('Could not load your letters: ' + error.message, 'error');
    setLetters(data);
    setLoading(false);
  }, [profile?.id]);

  useEffect(() => { load(); }, [load]);

  const openLetter = useCallback(async (l) => {
    setOpen(l);
    if (!l.viewed_at) {
      const { data } = await markLetter(l.id, false);
      if (data) setLetters((ls) => ls.map((x) => (x.id === l.id ? { ...x, viewed_at: data.viewed_at } : x)));
    }
  }, []);

  // Opened from a notification: /my-letters?letter=<id>
  const wanted = params.get('letter');
  useEffect(() => {
    if (!wanted || loading) return;
    const l = letters.find((x) => x.id === wanted);
    if (l) openLetter(l);
    setParams({}, { replace: true });
  }, [wanted, loading, letters, openLetter, setParams]);

  const acknowledge = async () => {
    setAcking(true);
    const { data, error } = await markLetter(open.id, true);
    setAcking(false);
    if (error) return showToast('Failed: ' + error.message, 'error');
    const next = { ...open, viewed_at: data.viewed_at, acknowledged_at: data.acknowledged_at };
    setOpen(next);
    setLetters((ls) => ls.map((x) => (x.id === next.id ? next : x)));
    showToast('Acknowledged — HR can see you have received the letter', 'success');
  };

  return (
    <>
      <Header title="My Letters" breadcrumb="Letters HR has issued to you" />
      <div className="page-content">
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}><div className="spinner" style={{ margin: '0 auto 16px' }} />Loading…</div>
        ) : letters.length === 0 ? (
          <div className="card" style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
            <i className="fas fa-envelope-open" style={{ fontSize: 28 }} />
            <p>No letters from HR.</p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {letters.map((l) => (
              <div key={l.id} className="card" style={{ padding: 16, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12 }} onClick={() => openLetter(l)}>
                <i className={`fas ${letterIcon(l.letter_type)}`} style={{ fontSize: 20, color: 'var(--primary)' }} />
                <div style={{ flex: 1 }}>
                  <strong>{LETTER_TYPES[l.letter_type]?.toManager ? l.subject : LETTER_TYPES[l.letter_type]?.label || l.subject}</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Issued {fmtDay(l.issued_at)}</div>
                </div>
                {l.acknowledged_at
                  ? <span className="badge badge-success">Acknowledged</span>
                  : <span className="badge badge-warning">{l.viewed_at ? 'Please acknowledge' : 'New'}</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      <Modal show={!!open} onClose={() => setOpen(null)} title={open ? LETTER_TYPES[open.letter_type]?.label || open.subject : ''} width="900px"
        footer={open && <>
          <LetterDownloadButtons html={open.body_html} letterhead={open.letterhead} fileName={open.subject || LETTER_TYPES[open.letter_type]?.short || 'Letter'} />
          <button className="btn btn-outline btn-sm" title="Print" onClick={() => printLetter({ html: open.body_html, letterhead: open.letterhead, title: open.subject }) || showToast('Allow pop-ups to print', 'error')}>
            <i className="fas fa-print" /> Print
          </button>
          {open.acknowledged_at ? (
            <span className="badge badge-success" style={{ padding: '8px 12px' }}>Acknowledged on {fmtDay(open.acknowledged_at)}</span>
          ) : (
            <button className="btn btn-primary" onClick={acknowledge} disabled={acking}>
              <i className="fas fa-check" /> {acking ? 'Saving…' : 'I acknowledge receipt'}
            </button>
          )}
        </>}
      >
        {open && <LetterSheet html={open.body_html} letterhead={open.letterhead} />}
      </Modal>
    </>
  );
}
