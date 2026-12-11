import { supabase } from '@/lib/supabase';
import { LETTER_TYPES, concernLines } from '@/lib/hrLetters';

// HR Letters (20261207_1): Attendance Warning Letter and PIP letter.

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
 * Issues a batch. `letters`: [{ emp, bodyHtml, fields, concerns, managerId }].
 * For a PIP each letter also starts a PIP (Performance > PIP) with the
 * concerns as its goals. Then every employee gets an in-app notification
 * (the app_notifications trigger pushes it to the CrewCore app) and the
 * letters go out by email. Returns { letters, pipErrors, emailResult, error }.
 */
export async function issueLetters({ tenantId, issuedBy, letterType, subject, letterhead, common, letters, onEmailProgress }) {
  const meta = LETTER_TYPES[letterType];
  const pipErrors = [];
  const rows = [];

  for (const l of letters) {
    let pipId = null;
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
      if (concerns.length) {
        const { error: goalErr } = await supabase.from('pip_goals').insert(
          concerns.map((title) => ({ pip_id: pipId, title, description: '', target_date: l.pipEnd || null })),
        );
        if (goalErr) {
          pipErrors.push(`${l.fields.employee_name} (goals): ${goalErr.message}`);
          await supabase.from('pips').delete().eq('id', pipId);
          continue;
        }
      }
    }
    rows.push({
      tenant_id: tenantId,
      profile_id: l.emp.id,
      letter_type: letterType,
      subject,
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

  const { data: saved, error } = await supabase.from('hr_letters').insert(rows).select('id, profile_id, body_html, letterhead');
  if (error) {
    // No letter was saved: take back the PIPs this batch just started (their
    // goals go with them), so issuing again does not leave a second PIP.
    const pipIds = rows.map((r) => r.pip_id).filter(Boolean);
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
    body: 'HR has issued you a letter. Open it to read and acknowledge.',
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
