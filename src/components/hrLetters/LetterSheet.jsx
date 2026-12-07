import { useEffect, useRef } from 'react';
import { LETTERHEADS, printableLetterHtml, sanitizeLetterHtml } from '@/lib/hrLetters';
import './LetterSheet.css';

/**
 * One letter on screen, on the company letterhead (logo on top, address
 * block below) — the same look the employee gets by email. `editable`
 * turns the body into an editor; `onChange` gets the cleaned HTML when the
 * editor loses focus.
 */
export default function LetterSheet({ html, letterhead, editable = false, onChange, minHeight = 600, editorRef }) {
  const lh = LETTERHEADS[letterhead];
  const ownRef = useRef(null);
  const bodyRef = editorRef || ownRef;

  // Set the HTML ourselves (not via React) while editing, so typing never
  // makes React re-render the content and jump the caret.
  useEffect(() => {
    if (bodyRef.current && bodyRef.current.innerHTML !== html) bodyRef.current.innerHTML = html || '';
  }, [html, bodyRef]);

  return (
    <div className="hr-letter-sheet" style={{ minHeight, borderColor: lh?.color || 'var(--border)' }}>
      {lh && <img className="hr-letter-logo" src={lh.logo} alt="" />}
      <div
        ref={bodyRef}
        className={`hr-letter-body${editable ? ' is-editing' : ''}`}
        contentEditable={editable}
        suppressContentEditableWarning
        spellCheck={editable}
        onBlur={editable ? (e) => onChange?.(sanitizeLetterHtml(e.currentTarget.innerHTML)) : undefined}
      />
      {lh && <img className="hr-letter-footer" src={lh.footer} alt="" />}
    </div>
  );
}

/**
 * Remembers where the caret last was inside `editorRef`, so a field picked
 * from the toolbar's dropdown (which takes the focus) goes in at that spot.
 * Returns insertText(text).
 */
export function useCaretInsert(editorRef) {
  const range = useRef(null);
  useEffect(() => {
    const onSel = () => {
      const sel = document.getSelection();
      if (sel?.rangeCount && editorRef.current?.contains(sel.anchorNode)) range.current = sel.getRangeAt(0).cloneRange();
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, [editorRef]);
  return (text) => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = document.getSelection();
    if (range.current && el.contains(range.current.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(range.current);
    }
    document.execCommand('insertText', false, text);
  };
}

/** Small formatting bar for an editable LetterSheet. */
export function LetterToolbar({ fields = [], onInsertField }) {
  const cmd = (name, value = null) => (e) => {
    e.preventDefault(); // keep the caret in the letter
    document.execCommand(name, false, value);
  };
  return (
    <div className="hr-letter-toolbar">
      <button type="button" className="btn btn-outline btn-sm" title="Bold" onMouseDown={cmd('bold')}><i className="fas fa-bold" /></button>
      <button type="button" className="btn btn-outline btn-sm" title="Italic" onMouseDown={cmd('italic')}><i className="fas fa-italic" /></button>
      <button type="button" className="btn btn-outline btn-sm" title="Underline" onMouseDown={cmd('underline')}><i className="fas fa-underline" /></button>
      <button type="button" className="btn btn-outline btn-sm" title="Bulleted list" onMouseDown={cmd('insertUnorderedList')}><i className="fas fa-list-ul" /></button>
      <button type="button" className="btn btn-outline btn-sm" title="Numbered list" onMouseDown={cmd('insertOrderedList')}><i className="fas fa-list-ol" /></button>
      <button type="button" className="btn btn-outline btn-sm" title="Align left" onMouseDown={cmd('justifyLeft')}><i className="fas fa-align-left" /></button>
      <button type="button" className="btn btn-outline btn-sm" title="Centre" onMouseDown={cmd('justifyCenter')}><i className="fas fa-align-center" /></button>
      <button type="button" className="btn btn-outline btn-sm" title="Align right" onMouseDown={cmd('justifyRight')}><i className="fas fa-align-right" /></button>
      {fields.length > 0 && (
        <select
          className="form-select"
          style={{ width: 'auto', minWidth: 190, height: 32, padding: '0 8px', fontSize: 13 }}
          value=""
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => { if (e.target.value) onInsertField?.(e.target.value); }}
        >
          <option value="">+ Insert employee field…</option>
          {fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
        </select>
      )}
    </div>
  );
}

/**
 * Opens the letter on A4 letterhead pages in a new window and prints it —
 * "Save as PDF" in the print dialog gives the PDF.
 */
export function printLetter({ html, letterhead, title }) {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open();
  w.document.write(printableLetterHtml({ bodyHtml: html, letterhead, title, assetBase: window.location.origin }));
  w.document.close();
  const go = () => { w.focus(); w.print(); };
  const imgs = [...w.document.images];
  if (!imgs.length) setTimeout(go, 100);
  else Promise.all(imgs.map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r; })))).then(() => setTimeout(go, 100));
  return true;
}
