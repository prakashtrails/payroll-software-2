import React, { useEffect, useState } from 'react';

// A 12-hour time box: Hour (1-12) · Minute (00-59) · AM / PM.
// The native <input type="time"> follows the phone / browser locale, so many
// employees saw a 24-hour clock. This always shows 12-hour, while value and
// onChange stay 'HH:MM' (24-hour) or '' so callers and the database don't change.

const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function split(value) {
  const m = /^(\d{1,2}):(\d{2})/.exec(value || '');
  if (!m) return { h: '', m: '', ap: '' };
  const h24 = Number(m[1]);
  return { h: String(h24 % 12 || 12), m: m[2], ap: h24 >= 12 ? 'PM' : 'AM' };
}

export default function TimeInput12({ value = '', onChange, disabled, id }) {
  const [parts, setParts] = useState(() => split(value));

  // Follow outside changes (form reset, HR loading a request's times).
  useEffect(() => {
    setParts((cur) => {
      const next = split(value);
      // Keep a half-picked time (hour not chosen yet) while value is still ''.
      if (!value && !cur.h) return cur;
      return next;
    });
  }, [value]);

  const update = (patch) => {
    const next = { ...parts, ...patch };
    if (next.h && !next.m) next.m = '00';
    if (next.h && !next.ap) next.ap = 'AM';
    setParts(next);
    if (!next.h) { onChange(''); return; }
    const h12 = Number(next.h);
    const h24 = next.ap === 'PM' ? (h12 % 12) + 12 : h12 % 12;
    onChange(`${String(h24).padStart(2, '0')}:${next.m}`);
  };

  const sel = { flex: 1, minWidth: 0, paddingLeft: 8, paddingRight: 4 };

  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      <select id={id} className="form-input" style={sel} disabled={disabled} aria-label="Hour"
        value={parts.h} onChange={(e) => update({ h: e.target.value })}>
        <option value="">Hr</option>
        {HOURS.map((h) => <option key={h} value={String(h)}>{h}</option>)}
      </select>
      <span style={{ fontWeight: 700, color: 'var(--text-muted)' }}>:</span>
      <select className="form-input" style={sel} disabled={disabled} aria-label="Minute"
        value={parts.m} onChange={(e) => update({ m: e.target.value })}>
        <option value="">Min</option>
        {MINUTES.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
      <select className="form-input" style={sel} disabled={disabled} aria-label="AM or PM"
        value={parts.ap} onChange={(e) => update({ ap: e.target.value })}>
        <option value="">AM/PM</option>
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  );
}
