import { useState } from 'react';
import { showToast } from '@/components/Toast';
import { LETTER_TYPES, blankLetterHtml } from '@/lib/hrLetters';

// Downloading HR letters (16 Dec 2026, Raniwala): a letter issued to someone
// as a PDF or a Word file, and the letter formats (PIP, PIP Review Record,
// Verbal / Written Warning) as templates. The PDF and Word code is loaded
// only when a download is asked for.

async function makeFile(kind, { bodyHtml, letterhead, fileName }) {
  if (kind === 'pdf') {
    const { downloadLetterPdf } = await import('@/lib/letterPdf');
    await downloadLetterPdf({ bodyHtml, letterhead, fileName });
  } else {
    const { downloadLetterDocx } = await import('@/lib/letterDocx');
    await downloadLetterDocx({ bodyHtml, letterhead, fileName });
  }
}

/** Runs one download at a time and says so if it fails; returns [busyKind, run]. */
function useDownload() {
  const [busy, setBusy] = useState(null);
  const run = async (kind, args) => {
    if (busy) return;
    setBusy(kind);
    try {
      await makeFile(kind, args);
    } catch (e) {
      showToast(`Could not make the ${kind === 'pdf' ? 'PDF' : 'Word file'}: ${e?.message || e}`, 'error');
    } finally {
      setBusy(null);
    }
  };
  return [busy, run];
}

/**
 * PDF and Word buttons for one letter (issued, or about to be).
 * `compact`: icon-only buttons for a table row.
 */
export function LetterDownloadButtons({ html, letterhead, fileName, compact = false }) {
  const [busy, run] = useDownload();
  const args = { bodyHtml: html, letterhead, fileName };
  const icon = (kind, cls) => <i className={`fas ${busy === kind ? 'fa-spinner fa-spin' : cls}`} />;
  return (
    <>
      <button type="button" className="btn btn-outline btn-sm" title="Download PDF" disabled={!!busy} onClick={() => run('pdf', args)}>
        {icon('pdf', 'fa-file-pdf')}{compact ? null : ' PDF'}
      </button>{' '}
      <button type="button" className="btn btn-outline btn-sm" title="Download Word (.docx)" disabled={!!busy} onClick={() => run('docx', args)}>
        {icon('docx', 'fa-file-word')}{compact ? null : ' Word'}
      </button>
    </>
  );
}

const TEMPLATE_CHOICES = [
  ['docx-blank', 'Word — blank, to fill in by hand'],
  ['pdf-blank', 'PDF — blank, to print and fill in'],
  ['docx-fields', 'Word — with {{fields}}, to edit and upload back'],
];

/**
 * "Download template" for a letter format: blank (every detail a line to
 * fill in) as Word or PDF, or as Word with the {{fields}} kept, which
 * "Upload Word format" reads back.
 */
export function TemplateDownloadMenu({ type, templateHtml, letterhead, companyName, style }) {
  const [busy, run] = useDownload();
  const label = LETTER_TYPES[type]?.short || 'Letter';
  const pick = (choice) => {
    if (!choice) return;
    const [kind, mode] = choice.split('-');
    const bodyHtml = mode === 'blank' ? blankLetterHtml(templateHtml, type, { companyName }) : templateHtml;
    run(kind, { bodyHtml, letterhead, fileName: `${label} - ${mode === 'blank' ? 'blank template' : 'format'}` });
  };
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, ...style }}>
      <select
        className="form-select"
        style={{ width: 'auto', minWidth: 210, height: 32, padding: '0 8px', fontSize: 13 }}
        value=""
        disabled={!!busy}
        title={`Download the ${LETTER_TYPES[type]?.label || 'letter'} format`}
        onChange={(e) => pick(e.target.value)}
      >
        <option value="">⬇ Download {label} template…</option>
        {TEMPLATE_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      {busy && <i className="fas fa-spinner fa-spin" style={{ color: 'var(--text-muted)' }} />}
    </span>
  );
}
