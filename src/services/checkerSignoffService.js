import { supabase } from '@/lib/supabase';

// payroll_checker_signoffs (20261212_1): one checkpoint per check of the
// Salary Sheet review's "For the payroll checker" panel — the employee HR
// assigned to review it, and HR's tick once it is checked. The database
// trigger stamps the names and times; this file only reads and writes the row.

const COLS = 'id, tenant_id, year, month, check_id, assigned_to, assigned_name, assigned_at, '
  + 'checked_by, checked_name, checked_at, checked_count, updated_at';

/** Table not created on this database yet (migration not applied). */
export const signoffsMissing = (error) => !!error && (
  error.code === '42P01' || error.code === 'PGRST205'
  || (/payroll_checker_signoffs/.test(error.message || '') && /does not exist|schema cache/.test(error.message || ''))
);

/** The month's sign-offs as `{ [check_id]: row }`. `month` is 0-based. */
export async function fetchCheckerSignoffs(tenantId, year, month) {
  const { data, error } = await supabase
    .from('payroll_checker_signoffs')
    .select(COLS)
    .eq('tenant_id', tenantId)
    .eq('year', year)
    .eq('month', month + 1);
  if (error) return { data: {}, error, missing: signoffsMissing(error) };
  return { data: Object.fromEntries((data || []).map((r) => [r.check_id, r])), error: null, missing: false };
}

/**
 * Changes one check's checkpoint (`patch`: assigned_to, or checked_by /
 * checked_count). Updates the row when there is
 * one, else creates it. Returns the saved row as the database has it.
 */
export async function saveCheckerSignoff(tenantId, year, month, checkId, patch, existingId = null) {
  const key = { tenant_id: tenantId, year, month: month + 1, check_id: checkId };
  const update = (id) => supabase.from('payroll_checker_signoffs').update(patch).eq('id', id).select(COLS).single();
  if (existingId) return update(existingId);
  const res = await supabase.from('payroll_checker_signoffs').insert({ ...key, ...patch }).select(COLS).single();
  // Someone else created it a moment ago: change theirs instead.
  if (res.error?.code === '23505') {
    const { data: row } = await supabase.from('payroll_checker_signoffs').select('id')
      .eq('tenant_id', tenantId).eq('year', year).eq('month', month + 1).eq('check_id', checkId).maybeSingle();
    if (row?.id) return update(row.id);
  }
  return res;
}

/** Live changes to the company's sign-offs. Returns the unsubscribe function. */
export function subscribeCheckerSignoffs(tenantId, onChange) {
  if (!tenantId) return () => {};
  const channel = supabase
    .channel(`checker-signoffs-${tenantId}-${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'payroll_checker_signoffs', filter: `tenant_id=eq.${tenantId}` }, (payload) => {
      const row = payload.new && Object.keys(payload.new).length ? payload.new : null;
      if (row) onChange(row);
    })
    .subscribe();
  return () => { supabase.removeChannel(channel); };
}
