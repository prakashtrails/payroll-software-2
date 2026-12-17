import { supabase } from '@/lib/supabase';

// KRAs (Key Result Areas) with the KPIs under each, one set per employee. HR and
// managers enter them on the web (src/crew/pages/performance/Kras.jsx); employees
// see theirs in the mobile app (Performance → KRAs), which reads these same
// tables. Row-level security lets admin, superadmin and manager write them for
// anyone in their company; an employee can only read their own (and update its
// progress).

/** List KRAs visible to the caller: their own, company-wide, or (for admin/manager) everyone's. */
export async function listKras(tenantId, { profileId = null } = {}) {
  let q = supabase
    .from('kras')
    .select('*, profile:profile_directory!kras_profile_id_fkey(first_name, middle_name, last_name, department), kra_kpis(*)')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false });
  if (profileId) q = q.or(`profile_id.eq.${profileId},profile_id.is.null`);
  const { data, error } = await q;
  return { data: data || [], error };
}

/** One employee's own KRAs (not the company-wide ones), with their KPIs, oldest first. */
export async function listEmployeeKras(tenantId, profileId) {
  const { data, error } = await supabase
    .from('kras')
    .select('*, kra_kpis(*)')
    .eq('tenant_id', tenantId)
    .eq('profile_id', profileId)
    .order('created_at', { ascending: true });
  return { data: (data || []).map(sortKpis), error };
}

/** My KRAs: my own plus the company-wide ones. */
export async function listMyKras(tenantId, profileId) {
  const { data, error } = await supabase
    .from('kras')
    .select('*, kra_kpis(*)')
    .eq('tenant_id', tenantId)
    .or(`profile_id.eq.${profileId},profile_id.is.null`)
    .neq('status', 'Archived')
    .order('created_at', { ascending: true });
  return { data: (data || []).map(sortKpis), error };
}

/** How many KRAs each employee has (Archived ones left out): { [profileId]: count }. */
export async function countKrasByEmployee(tenantId) {
  const { data, error } = await supabase
    .from('kras')
    .select('profile_id')
    .eq('tenant_id', tenantId)
    .not('profile_id', 'is', null)
    .neq('status', 'Archived');
  const counts = {};
  for (const r of data || []) counts[r.profile_id] = (counts[r.profile_id] || 0) + 1;
  return { data: counts, error };
}

function sortKpis(k) {
  return { ...k, kra_kpis: [...(k.kra_kpis || [])].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))) };
}

const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));

function kpiRow(kpi) {
  return {
    title: String(kpi.title || '').trim(),
    target: String(kpi.target || '').trim(),
    achieved: String(kpi.achieved || '').trim(),
    target_value: num(kpi.target_value),
    current_value: num(kpi.current_value),
    unit: String(kpi.unit || '').trim(),
  };
}

/**
 * Saves a KRA and its KPIs in one go. `kra.id` set = update; KPIs are matched by id:
 * a KPI with an id is updated, without one is added, and one no longer listed is removed.
 */
export async function saveKraWithKpis({ tenantId, profileId, createdBy, kra, kpis }) {
  const row = {
    title: String(kra.title || '').trim(),
    description: String(kra.description || '').trim(),
    weight: num(kra.weight) ?? 0,
    period_start: kra.period_start || null,
    period_end: kra.period_end || null,
    status: kra.status || 'Active',
  };
  let kraId = kra.id;
  if (kraId) {
    const { error } = await supabase.from('kras').update(row).eq('id', kraId);
    if (error) return { error };
  } else {
    const { data, error } = await supabase
      .from('kras')
      .insert([{ ...row, tenant_id: tenantId, profile_id: profileId, scope: 'individual', created_by: createdBy }])
      .select('id')
      .single();
    if (error) return { error };
    kraId = data.id;
  }

  const wanted = (kpis || []).filter((k) => String(k.title || '').trim());
  const keepIds = wanted.filter((k) => k.id).map((k) => k.id);
  if (kra.id) {
    let del = supabase.from('kra_kpis').delete().eq('kra_id', kraId);
    if (keepIds.length) del = del.not('id', 'in', `(${keepIds.join(',')})`);
    const { error } = await del;
    if (error) return { error, kraId };
  }
  for (const k of wanted.filter((x) => x.id)) {
    const { error } = await supabase.from('kra_kpis').update(kpiRow(k)).eq('id', k.id);
    if (error) return { error, kraId };
  }
  const fresh = wanted.filter((x) => !x.id).map((k) => ({ ...kpiRow(k), kra_id: kraId }));
  if (fresh.length) {
    const { error } = await supabase.from('kra_kpis').insert(fresh);
    if (error) return { error, kraId };
  }
  return { error: null, kraId };
}

export async function updateKra(id, payload) {
  const { error } = await supabase.from('kras').update(payload).eq('id', id);
  return { error };
}

export async function updateKraProgress(id, progressPercent) {
  const { error } = await supabase.from('kras').update({ progress_percent: progressPercent }).eq('id', id);
  return { error };
}

export async function deleteKra(id) {
  const { error } = await supabase.from('kras').delete().eq('id', id);
  return { error };
}

/** Copies one employee's KRAs (with their KPIs, progress reset) to other employees. */
export async function copyKrasToEmployees({ tenantId, createdBy, fromKras, toProfileIds }) {
  let copied = 0;
  for (const pid of toProfileIds) {
    for (const k of fromKras) {
      const { error } = await saveKraWithKpis({
        tenantId,
        profileId: pid,
        createdBy,
        kra: { title: k.title, description: k.description, weight: k.weight, period_start: k.period_start, period_end: k.period_end },
        kpis: (k.kra_kpis || []).map((x) => ({ title: x.title, target: x.target, target_value: x.target_value, unit: x.unit })),
      });
      if (error) return { error, copied };
      copied += 1;
    }
  }
  return { error: null, copied };
}
