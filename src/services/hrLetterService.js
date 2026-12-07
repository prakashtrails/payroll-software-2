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
export async function issueLetters({ tenantId, issuedBy, letterType, subject, letterhead, common, letters }) {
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
      if (pipErr) {
        pipErrors.push(`${l.fields.employee_name}: ${pipErr.message}`);
      } else {
        pipId = pip.id;
        if (concerns.length) {
          const { error: goalErr } = await supabase.from('pip_goals').insert(
            concerns.map((title) => ({ pip_id: pipId, title, description: '', target_date: l.pipEnd || null })),
          );
          if (goalErr) pipErrors.push(`${l.fields.employee_name} (goals): ${goalErr.message}`);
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

  const { data: saved, error } = await supabase.from('hr_letters').insert(rows).select('id, profile_id');
  if (error) return { letters: [], pipErrors, emailResult: null, error };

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

  const emailResult = await emailLetters((saved || []).map((s) => s.id));
  return { letters: saved || [], pipErrors, emailResult, error: null };
}

/**
 * Emails letters through the hr-letter-email edge function, which writes
 * email_status on each row. Never throws: { results, error }.
 */
export async function emailLetters(letterIds) {
  if (!letterIds?.length) return { results: [], error: null };
  try {
    const { data, error } = await supabase.functions.invoke('hr-letter-email', { body: { letter_ids: letterIds } });
    if (error) {
      let message = error.message;
      try { message = (await error.context?.json?.())?.error || message; } catch { /* keep message */ }
      return { results: [], error: message };
    }
    return { results: data?.results || [], error: data?.error || null };
  } catch (e) {
    return { results: [], error: e.message || 'Email could not be sent' };
  }
}
