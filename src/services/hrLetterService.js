import { supabase } from '@/lib/supabase';
import { LETTER_TYPES, FIRST_WARNING_TYPES, concernLines, isoFromLetterDate } from '@/lib/hrLetters';

// HR Letters (20261207_1): Attendance Warning Letter and PIP letter.
// 14 Dec 2026 (20261214_1): Verbal / Written Warning letters and the PIP Review
// Record, which is sent to the employee's reporting manager (the row's
// profile_id is the manager; fields.about_profile_id is the employee).

const EMPLOYEE_COLUMNS = 'id, first_name, middle_name, last_name, employee_id, essl_employee_code, designation, department, division, outlet_id, outlet_location, manager_id, hod_id, email, role, status';

/** Active employees HR can issue a letter to, with what the letter prints. */
export async function listLetterEmployees(tenantId) {
  const { data, error } = await supabase
    .from('profiles')
    .select(EMPLOYEE_COLUMNS)
    .eq('tenant_id', tenantId)
    .eq('status', 'Active')
    .neq('role', 'superadmin')
    .order('first_name');
  return { data: data || [], error };
}

/** The company's saved template for each letter type (missing = the default). */
export async function listLetterTemplates(tenantId) {
  const { data, error } = await supabase
    .from('hr_letter_templates')
    .select('*')
    .eq('tenant_id', tenantId);
  return { data: data || [], error };
}

export async function saveLetterTemplate(tenantId, letterType, { subject, bodyHtml }, updatedBy) {
  const { error } = await supabase
    .from('hr_letter_templates')
    .upsert([{
      tenant_id: tenantId,
      letter_type: letterType,
      subject: subject || '',
      body_html: bodyHtml,
      updated_by: updatedBy,
      updated_at: new Date().toISOString(),
    }], { onConflict: 'tenant_id,letter_type' });
  return { error };
}

/** Back to the built-in format. */
export async function deleteLetterTemplate(tenantId, letterType) {
  const { error } = await supabase
    .from('hr_letter_templates')
    .delete()
    .eq('tenant_id', tenantId)
    .eq('letter_type', letterType);
  return { error };
}

const LETTER_SELECT = '*, employee:profile_directory!hr_letters_profile_id_fkey(first_name, middle_name, last_name, employee_id, department, designation)';

/** Every issued letter (HR). */
export async function listIssuedLetters(tenantId, { letterType } = {}) {
  let q = supabase
    .from('hr_letters')
    .select(LETTER_SELECT)
    .eq('tenant_id', tenantId)
    .order('issued_at', { ascending: false })
    .limit(500);
  if (letterType) q = q.eq('letter_type', letterType);
  const { data, error } = await q;
  return { data: data || [], error };
}

/**
 * Open PIPs (In Process) for the PIP Review Record, each with its goals and
 * the date of the PIP letter that started it (if it was started by one).
 */
export async function listOpenPipsForReview(tenantId) {
  const { data: pips, error } = await supabase
    .from('pips')
    .select('id, profile_id, manager_id, start_date, end_date, reason, status, pip_goals(title)')
    .eq('tenant_id', tenantId)
    .eq('status', 'In Process')
    .order('created_at', { ascending: false });
  if (error) return { data: [], error };
  const ids = (pips || []).map((p) => p.id);
  const letterDate = new Map();
  if (ids.length) {
    const { data: ls } = await supabase
      .from('hr_letters').select('pip_id, issued_at, fields')
      .eq('tenant_id', tenantId).eq('letter_type', 'pip').in('pip_id', ids);
    for (const l of ls || []) letterDate.set(l.pip_id, isoFromLetterDate(l.fields?.letter_date) || String(l.issued_at).slice(0, 10));
  }
  return { data: (pips || []).map((p) => ({ ...p, letter_date: letterDate.get(p.id) || null })), error: null };
}

/**
 * The verbal warning each employee was last given, as recorded by their
 * latest Verbal Warning Letter: Map(profile_id → 'YYYY-MM-DD'), for the
 * Written Warning's "A verbal warning … was given to you on".
 */
export async function latestFirstWarnings(tenantId, profileIds) {
  const out = new Map();
  if (!profileIds?.length) return { data: out, error: null };
  const { data, error } = await supabase
    .from('hr_letters').select('profile_id, issued_at, fields')
    .eq('tenant_id', tenantId).in('letter_type', FIRST_WARNING_TYPES).in('profile_id', profileIds)
    .order('issued_at', { ascending: true });
  for (const l of data || []) {
    out.set(l.profile_id, isoFromLetterDate(l.fields?.verbal_warning_date) || isoFromLetterDate(l.fields?.letter_date) || String(l.issued_at).slice(0, 10));
  }
  return { data: out, error };
}

/**
 * The letters of one PIP: the PIP letter and the review records sent for it
 * (16 Dec 2026). HR sees them all; anyone else only those addressed to them
 * (a manager, the review records they were sent) — row security decides.
 */
export async function listPipLetters(pipId) {
  const { data, error } = await supabase
    .from('hr_letters')
    .select('id, letter_type, subject, body_html, letterhead, issued_at, fields')
    .eq('pip_id', pipId)
    .order('issued_at', { ascending: true });
  return { data: data || [], error };
}

/** The signed-in employee's own letters. */
export async function listMyLetters(profileId) {
  const { data, error } = await supabase
    .from('hr_letters')
    .select('id, letter_type, subject, body_html, letterhead, issued_at, viewed_at, acknowledged_at')
    .eq('profile_id', profileId)
    .order('issued_at', { ascending: false });
  return { data: data || [], error };
}

/** Employee opened (and optionally acknowledged) their letter. */
export async function markLetter(letterId, acknowledge = false) {
  const { data, error } = await supabase.rpc('hr_letter_mark', { p_letter_id: letterId, p_acknowledge: acknowledge });
  return { data, error };
}

/**
 * Issues a batch. `letters`: [{ emp, bodyHtml, fields, concerns, managerId, subject?, pipId? }].
 * `emp` is who the letter goes to: the employee, or for a PIP Review Record
 * their reporting manager (with `pipId` the PIP it reviews).
 * For a PIP each letter also starts a PIP (Performance > PIP) with the
 * concerns as its goals. Then every employee gets an in-app notification
 * (the app_notifications trigger pushes it to the CrewCore app) and the
 * letters go out by email. Returns { letters, pipErrors, emailResult, error }.
 */
export async function issueLetters({ tenantId, issuedBy, letterType, subject, letterhead, common, letters, onEmailProgress }) {
  const meta = LETTER_TYPES[letterType];
  const pipErrors = [];
  const rows = [];
  // PIPs this batch starts (a PIP Review Record points at an existing one,
  // which must never be taken back).
  const startedPipIds = [];

  for (const l of letters) {
    let pipId = l.pipId || null;
    if (letterType === 'pip') {
      const concerns = concernLines(l.concerns);
      const { data: pip, error: pipErr } = await supabase
        .from('pips')
        .insert([{
          tenant_id: tenantId,
          profile_id: l.emp.id,
          manager_id: l.managerId || null,
          created_by: issuedBy,
          reason: concerns.join('; ') || 'Performance Improvement Plan',
          start_date: common.pip_start,
          end_date: l.pipEnd,
        }])
        .select('id')
        .single();
      // A PIP letter goes out only with its PIP: if the PIP or its goals
      // could not be saved, this employee is left out of the batch (HR sees
      // why and can issue again) instead of getting a letter nothing tracks.
      if (pipErr) {
        pipErrors.push(`${l.fields.employee_name}: ${pipErr.message}`);
        continue;
      }
      pipId = pip.id;
      startedPipIds.push(pipId);
      if (concerns.length) {
        const { error: goalErr } = await supabase.from('pip_goals').insert(
          concerns.map((title) => ({ pip_id: pipId, title, description: '', target_date: l.pipEnd || null })),
        );
        if (goalErr) {
          pipErrors.push(`${l.fields.employee_name} (goals): ${goalErr.message}`);
          await supabase.from('pips').delete().eq('id', pipId);
          startedPipIds.pop();
          continue;
        }
      }
    }
    rows.push({
      tenant_id: tenantId,
      profile_id: l.emp.id,
      letter_type: letterType,
      subject: l.subject || subject,
      body_html: l.bodyHtml,
      letterhead: letterhead || null,
      fields: { ...common, ...l.plainFields },
      pip_id: pipId,
      issued_by: issuedBy,
      email_to: l.emp.email || null,
    });
  }

  if (!rows.length) {
    return { letters: [], pipErrors, emailResult: null, error: { message: 'No letter was issued — the PIP could not be started' } };
  }

  const { data: saved, error: insErr } = await supabase.from('hr_letters').insert(rows).select('id, profile_id, body_html, letterhead, fields');
  // 23514: the database does not know this letter type yet (20261214_1 not applied).
  const error = insErr?.code === '23514' && /letter_type/.test(insErr.message || '')
    ? { ...insErr, message: `${meta.label} letters need the database update 20261214_1 (hr_letters_more_types) — ask the admin to apply it` }
    : insErr;
  if (error) {
    // No letter was saved: take back the PIPs this batch just started (their
    // goals go with them), so issuing again does not leave a second PIP.
    const pipIds = startedPipIds;
    if (pipIds.length) {
      const { error: undoErr } = await supabase.from('pips').delete().in('id', pipIds);
      if (undoErr) pipErrors.push(`PIPs started for this batch could not be removed: ${undoErr.message}`);
    }
    return { letters: [], pipErrors, emailResult: null, error };
  }

  // In-app + push. A failed notification must not undo the letters.
  const notes = (saved || []).map((s) => ({
    tenant_id: tenantId,
    profile_id: s.profile_id,
    actor_id: issuedBy,
    type: 'hr_letter',
    title: meta.notifyTitle,
    body: meta.toManager
      ? `HR has sent you ${s.fields?.employee_name || 'your team member'}'s PIP review record to complete.`
      : 'HR has issued you a letter. Open it to read and acknowledge.',
    link_key: 'hr_letters',
    related_id: s.id,
  }));
  if (notes.length) {
    const { error: nErr } = await supabase.from('app_notifications').insert(notes);
    if (nErr) console.error('hr letter notifications failed:', nErr.message);
  }

  const emailResult = await emailLetters(saved || [], { onProgress: onEmailProgress });
  return { letters: saved || [], pipErrors, emailResult, error: null };
}

/**
 * Emails letters through the hr-letter-email edge function, which cc's each
 * employee's reporting manager and writes email_status on each row. Every
 * letter goes with its PDF (made here, in the browser), a few letters per
 * call to keep each request small. `letters`: [{ id, body_html, letterhead }].
 * A letter whose PDF could not be made is still emailed, without it.
 * Never throws: { results, error, pdfErrors }.
 */
const EMAIL_CHUNK = 3;

export async function emailLetters(letters, { onProgress } = {}) {
  if (!letters?.length) return { results: [], error: null, pdfErrors: 0 };
  const { letterPdf } = await import('@/lib/letterPdf');
  const results = [];
  let pdfErrors = 0;
  let lastError = null;
  for (let i = 0; i < letters.length; i += EMAIL_CHUNK) {
    const chunk = letters.slice(i, i + EMAIL_CHUNK);
    const pdfs = {};
    for (const l of chunk) {
      try {
        pdfs[l.id] = (await letterPdf({ bodyHtml: l.body_html, letterhead: l.letterhead })).base64;
      } catch (e) {
        pdfErrors += 1;
        console.error('letter pdf failed:', e);
      }
    }
    onProgress?.(Math.min(i + chunk.length, letters.length), letters.length);
    try {
      const { data, error } = await supabase.functions.invoke('hr-letter-email', { body: { letter_ids: chunk.map((l) => l.id), pdfs } });
      if (error) {
        let message = error.message;
        try { message = (await error.context?.json?.())?.error || message; } catch { /* keep message */ }
        lastError = message;
        // Not set up / not allowed: the other chunks would fail the same way.
        if ([401, 403, 503].includes(error.context?.status)) break;
        continue;
      }
      if (data?.error) lastError = data.error;
      results.push(...(data?.results || []));
    } catch (e) {
      lastError = e.message || 'Email could not be sent';
    }
  }
  return { results, error: results.length ? null : lastError, partialError: results.length ? lastError : null, pdfErrors };
}
