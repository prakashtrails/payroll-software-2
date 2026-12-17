import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Copy, Flag, Pencil, Plus, RotateCcw, Search, Smartphone, Trash2, UsersRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Avatar, Badge, Button, Card, cx, Drawer, EmptyState, ErrorState, Field, Input, Select, Skeleton, TextField, useToast } from '@/crew/components/ui';
import { useAuth as useAppAuth } from '@/context/AuthContext';
import { fmtDate } from '@/crew/lib/format';
import { listColleagues } from '@/services/employeeService';
import { copyKrasToEmployees, countKrasByEmployee, deleteKra, listEmployeeKras, listMyKras, saveKraWithKpis, updateKra } from '@/services/kraService';

/** Roles the database lets write KRAs (row-level security on kras / kra_kpis). */
export const KRA_EDITOR_ROLES = new Set(['admin', 'superadmin', 'manager']);
const HR_ROLES = new Set(['admin', 'superadmin']);

const personName = (p) => [p?.first_name, p?.middle_name, p?.last_name].map((x) => (x ?? '').trim()).filter(Boolean).join(' ') || 'Employee';
const fmtVal = (text, value, unit) => {
    const v = (text ?? '').toString().trim() || (value ?? value === 0 ? String(value) : '');
    if (!v) return '—';
    return unit ? `${v} ${unit}` : v;
};
const STATUS_TONE = { Active: 'info', Completed: 'success', Archived: 'neutral' };

/**
 * KRAs and the KPIs under each, employee by employee. HR (and managers, for their team) enter them here; the
 * employee sees them in the mobile app under Performance → KRAs, and below under "My KRAs".
 */
export function Kras() {
    const { profile } = useAppAuth();
    const editor = KRA_EDITOR_ROLES.has(profile?.role);
    const [view, setView] = useState(editor ? 'employees' : 'mine');
    return (<div className="space-y-4">
      {editor && (<div className="inline-flex rounded-xl border border-border bg-surface p-1">
          {[{ id: 'employees', label: 'By employee' }, { id: 'mine', label: 'My KRAs' }].map((t) => (<button key={t.id} onClick={() => setView(t.id)} className={cx('rounded-lg px-3 py-1.5 text-sm font-medium', view === t.id ? 'bg-brand-surface text-brand-text' : 'text-fg-muted hover:text-fg')}>{t.label}</button>))}
        </div>)}
      {view === 'employees' && editor ? <EmployeeKras /> : <MyKras />}
    </div>);
}

// ───────────────────────────── my KRAs (read only) ─────────────────────────────
function MyKras() {
    const { profile, tenant } = useAppAuth();
    const tenantId = profile?.tenant_id ?? tenant?.id;
    const q = useQuery({
        queryKey: ['kras', 'mine', tenantId, profile?.id],
        enabled: !!tenantId && !!profile?.id,
        queryFn: async () => {
            const { data, error } = await listMyKras(tenantId, profile.id);
            if (error) throw new Error(error.message);
            return data;
        },
    });
    if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()}/>;
    if (q.isLoading) return <Skeleton className="h-40"/>;
    const rows = q.data ?? [];
    if (!rows.length) return <Card><EmptyState icon={<Flag className="size-6"/>} title="No KRAs yet" body="HR or your manager sets your Key Result Areas and the KPIs under each. They show here and in the CrewCore app."/></Card>;
    return (<div className="grid gap-4 lg:grid-cols-2">
      {rows.map((k) => <KraCard key={k.id} k={k}/>)}
    </div>);
}

// ───────────────────────────── by employee (HR / manager) ─────────────────────────────
function EmployeeKras() {
    const { profile, tenant } = useAppAuth();
    const tenantId = profile?.tenant_id ?? tenant?.id;
    const hr = HR_ROLES.has(profile?.role);
    const [search, setSearch] = useState('');
    const [dept, setDept] = useState('');
    const [picked, setPicked] = useState(null);

    const people = useQuery({
        queryKey: ['kras', 'people', tenantId],
        enabled: !!tenantId,
        queryFn: async () => {
            const { data, error } = await listColleagues(tenantId);
            if (error) throw new Error(error.message);
            return data;
        },
        staleTime: 60_000,
    });
    const counts = useQuery({
        queryKey: ['kras', 'counts', tenantId],
        enabled: !!tenantId,
        queryFn: async () => {
            const { data, error } = await countKrasByEmployee(tenantId);
            if (error) throw new Error(error.message);
            return data;
        },
    });

    // HR sees everyone; a manager sees the people who report to them.
    const scoped = useMemo(() => (people.data ?? []).filter((p) => hr || p.manager_id === profile?.id), [people.data, hr, profile?.id]);
    const departments = useMemo(() => [...new Set(scoped.map((p) => p.department).filter(Boolean))].sort(), [scoped]);
    const list = useMemo(() => {
        const s = search.trim().toLowerCase();
        return scoped.filter((p) => (!dept || p.department === dept) && (!s || `${personName(p)} ${p.employee_id ?? ''} ${p.designation ?? ''}`.toLowerCase().includes(s)));
    }, [scoped, search, dept]);

    if (people.error) return <ErrorState error={people.error} retry={() => people.refetch()}/>;
    const current = picked ? scoped.find((p) => p.id === picked) : null;

    return (<div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <Card className="flex max-h-[75vh] flex-col overflow-hidden">
        <div className="space-y-2 border-b border-border p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle"/>
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, code, designation" className="pl-9"/>
          </div>
          {departments.length > 1 && (<Select value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">All departments</option>
              {departments.map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>)}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto scroll-quiet">
          {people.isLoading ? <div className="space-y-2 p-3"><Skeleton className="h-10"/><Skeleton className="h-10"/><Skeleton className="h-10"/></div>
            : !list.length ? <p className="p-4 text-sm text-fg-muted">{hr ? 'No employees match.' : 'Nobody reports to you, or nobody matches.'}</p>
                : list.map((p) => {
                    const n = counts.data?.[p.id] ?? 0;
                    return (<button key={p.id} onClick={() => setPicked(p.id)} className={cx('flex w-full items-center gap-3 border-b border-border px-3 py-2.5 text-left last:border-0', picked === p.id ? 'bg-brand-surface' : 'hover:bg-bg-subtle')}>
                      <Avatar name={personName(p)} size="sm"/>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-fg">{personName(p)}</span>
                        <span className="block truncate text-xs text-fg-muted">{[p.employee_id, p.designation, p.department].filter(Boolean).join(' · ')}</span>
                      </span>
                      <Badge tone={n ? 'brand' : 'neutral'}>{n ? `${n} KRA${n === 1 ? '' : 's'}` : 'None'}</Badge>
                    </button>);
                })}
        </div>
        <div className="border-t border-border px-3 py-2 text-xs text-fg-subtle">{list.length} of {scoped.length} employee{scoped.length === 1 ? '' : 's'}</div>
      </Card>
      {current ? <EmployeePlan key={current.id} person={current} people={scoped}/> : (<Card><EmptyState icon={<UsersRound className="size-6"/>} title="Choose an employee" body="Pick someone on the left to enter their KRAs and the KPIs under each. The employee sees them in the CrewCore app under Performance → KRAs."/></Card>)}
    </div>);
}

function EmployeePlan({ person, people }) {
    const { profile, tenant } = useAppAuth();
    const tenantId = profile?.tenant_id ?? tenant?.id;
    const qc = useQueryClient();
    const toast = useToast();
    const [editing, setEditing] = useState(null); // 'new' | kra
    const [copying, setCopying] = useState(false);
    const [showArchived, setShowArchived] = useState(false);
    const q = useQuery({
        queryKey: ['kras', 'employee', tenantId, person.id],
        enabled: !!tenantId,
        queryFn: async () => {
            const { data, error } = await listEmployeeKras(tenantId, person.id);
            if (error) throw new Error(error.message);
            return data;
        },
    });
    const all = q.data ?? [];
    const rows = all.filter((k) => showArchived || k.status !== 'Archived');
    const live = all.filter((k) => k.status !== 'Archived');
    const totalWeight = live.reduce((a, k) => a + Number(k.weight || 0), 0);
    const archivedCount = all.length - live.length;
    const refresh = () => void qc.invalidateQueries({ queryKey: ['kras'] });

    async function setStatus(k, status) {
        const { error } = await updateKra(k.id, { status, ...(status === 'Completed' ? { progress_percent: 100 } : {}) });
        if (error) return toast('danger', error.message || 'Could not update the KRA.');
        toast('success', status === 'Completed' ? 'Marked completed.' : status === 'Archived' ? 'KRA archived.' : 'KRA reopened.');
        refresh();
    }
    async function remove(k) {
        const { error } = await deleteKra(k.id);
        if (error) return toast('danger', error.message || 'Could not delete the KRA.');
        toast('success', 'KRA deleted.');
        refresh();
    }

    return (<div className="space-y-4">
      <Card className="flex flex-wrap items-center gap-4 p-5">
        <Avatar name={personName(person)} size="lg"/>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-fg">{personName(person)}</div>
          <div className="text-sm text-fg-muted">{[person.employee_id, person.designation, person.department].filter(Boolean).join(' · ') || 'Employee'}</div>
          <div className="mt-2 max-w-sm">
            <div className="flex justify-between text-xs text-fg-muted"><span>{live.length} KRA{live.length === 1 ? '' : 's'} · weights</span><span className={cx('tabular', totalWeight === 100 ? 'text-success-text' : 'text-warning-text')}>{totalWeight}% of 100%</span></div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-bg-subtle"><div className={cx('h-full rounded-full transition-all', totalWeight === 100 ? 'bg-success-solid' : totalWeight > 100 ? 'bg-danger-solid' : 'bg-warning-solid')} style={{ width: `${Math.min(100, totalWeight)}%` }}/></div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {live.length > 0 && people.length > 1 && <Button variant="secondary" icon={<Copy className="size-4"/>} onClick={() => setCopying(true)}>Copy to others</Button>}
          <Button icon={<Plus className="size-4"/>} onClick={() => setEditing('new')}>Add KRA</Button>
        </div>
      </Card>
      <div className="flex items-center gap-2 rounded-xl border border-info-border bg-info-surface px-4 py-2.5 text-sm text-info-text">
        <Smartphone className="size-4 shrink-0"/> {personName(person)} sees these in the CrewCore app under Performance → KRAs, and can update their progress there.
      </div>
      {q.error ? <ErrorState error={q.error} retry={() => q.refetch()}/> : q.isLoading ? <Skeleton className="h-40"/> : !rows.length ? (<Card><EmptyState icon={<Flag className="size-6"/>} title="No KRAs yet" body="Add each Key Result Area with its weight, and the KPIs (with targets) that measure it." action={<Button icon={<Plus className="size-4"/>} onClick={() => setEditing('new')}>Add KRA</Button>}/></Card>) : (<div className="grid gap-4 xl:grid-cols-2">
          {rows.map((k) => (<KraCard key={k.id} k={k} actions={<>
                <Button size="sm" variant="ghost" icon={<Pencil className="size-4"/>} onClick={() => setEditing(k)}>Edit</Button>
                {k.status === 'Active' && <Button size="sm" variant="ghost" icon={<CheckCircle2 className="size-4"/>} onClick={() => void setStatus(k, 'Completed')}>Mark completed</Button>}
                {k.status !== 'Active' && <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4"/>} onClick={() => void setStatus(k, 'Active')}>Reopen</Button>}
                {k.status !== 'Archived' && <Button size="sm" variant="ghost" onClick={() => void setStatus(k, 'Archived')}>Archive</Button>}
                <ConfirmDelete onConfirm={() => void remove(k)}/>
              </>}/>))}
        </div>)}
      {archivedCount > 0 && <button onClick={() => setShowArchived((v) => !v)} className="text-sm text-brand-text hover:underline">{showArchived ? 'Hide' : 'Show'} {archivedCount} archived KRA{archivedCount === 1 ? '' : 's'}</button>}
      <KraDrawer value={editing} person={person} onClose={() => setEditing(null)} onSaved={refresh}/>
      <CopyDrawer open={copying} from={person} kras={live} people={people.filter((p) => p.id !== person.id)} onClose={() => setCopying(false)} onDone={refresh}/>
    </div>);
}

function ConfirmDelete({ onConfirm }) {
    const [armed, setArmed] = useState(false);
    if (!armed) return <Button size="sm" variant="ghost" icon={<Trash2 className="size-4"/>} onClick={() => setArmed(true)}>Delete</Button>;
    return (<span className="inline-flex gap-1">
      <Button size="sm" variant="danger" onClick={() => { setArmed(false); onConfirm(); }}>Delete KRA</Button>
      <Button size="sm" variant="ghost" onClick={() => setArmed(false)}>Keep</Button>
    </span>);
}

// ───────────────────────────── card ─────────────────────────────
function KraCard({ k, actions }) {
    const progress = Math.max(0, Math.min(100, Number(k.progress_percent || 0)));
    const kpis = k.kra_kpis ?? [];
    return (<Card className="flex h-full flex-col p-5">
      <div className="flex flex-wrap items-center gap-1.5">
        {Number(k.weight) > 0 && <Badge tone="brand">{Number(k.weight)}%</Badge>}
        {k.scope === 'company' && <Badge tone="info">Company-wide</Badge>}
        {k.status !== 'Active' && <Badge tone={STATUS_TONE[k.status] ?? 'neutral'}>{k.status}</Badge>}
        {k.period_start && k.period_end && <span className="text-xs text-fg-subtle">{fmtDate(k.period_start, { day: 'numeric', month: 'short', year: 'numeric' })} → {fmtDate(k.period_end, { day: 'numeric', month: 'short', year: 'numeric' })}</span>}
      </div>
      <div className="mt-1.5 font-semibold text-fg">{k.title}</div>
      {k.description && <p className="mt-1 whitespace-pre-wrap text-sm text-fg-muted">{k.description}</p>}
      <div className="mt-3 flex items-center gap-3">
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-bg-subtle"><div className={cx('h-full rounded-full', progress >= 100 ? 'bg-success-solid' : 'bg-brand')} style={{ width: `${progress}%` }}/></div>
        <span className="text-xs font-semibold tabular text-fg">{progress}%</span>
      </div>
      <div className="mt-4 overflow-hidden rounded-xl border border-border">
        <table className="w-full text-sm">
          <thead className="bg-bg-subtle text-left text-xs text-fg-muted">
            <tr><th className="px-3 py-2 font-medium">KPI</th><th className="px-3 py-2 font-medium">Target</th><th className="px-3 py-2 font-medium">Achieved</th></tr>
          </thead>
          <tbody>
            {!kpis.length ? (<tr><td colSpan={3} className="px-3 py-3 text-fg-subtle">No KPIs yet.</td></tr>) : kpis.map((x) => (<tr key={x.id} className="border-t border-border">
                <td className="px-3 py-2 text-fg">{x.title}</td>
                <td className="px-3 py-2 tabular text-fg-muted">{fmtVal(x.target, x.target_value, x.unit)}</td>
                <td className="px-3 py-2 tabular text-fg-muted">{fmtVal(x.achieved, x.current_value, x.unit)}</td>
              </tr>))}
          </tbody>
        </table>
      </div>
      {actions && <div className="mt-auto flex flex-wrap gap-1 pt-4">{actions}</div>}
    </Card>);
}

// ───────────────────────────── add / edit drawer ─────────────────────────────
const blankKpi = () => ({ title: '', target: '', unit: '', achieved: '' });
function KraDrawer({ value, person, onClose, onSaved }) {
    const { profile, tenant } = useAppAuth();
    const tenantId = profile?.tenant_id ?? tenant?.id;
    const toast = useToast();
    const k = value && value !== 'new' ? value : null;
    const [f, setF] = useState(null);
    const [was, setWas] = useState(undefined);
    const [busy, setBusy] = useState(false);
    // Reset the form whenever a different KRA (or "new") is opened.
    if (value !== was) {
        setWas(value);
        setF(value ? {
            title: k?.title ?? '',
            description: k?.description ?? '',
            weight: k && Number(k.weight) ? String(Number(k.weight)) : '',
            period_start: k?.period_start ?? '',
            period_end: k?.period_end ?? '',
            progress: k ? String(Number(k.progress_percent || 0)) : '0',
            kpis: k ? (k.kra_kpis ?? []).map((x) => ({
                id: x.id,
                title: x.title,
                target: x.target || (x.target_value ?? '') + '',
                unit: x.unit ?? '',
                achieved: x.achieved || (x.current_value ?? '') + '',
            })) : [blankKpi()],
        } : null);
    }
    if (!f) return <Drawer open={false} onClose={onClose} title=""/>;
    const setKpi = (i, patch) => setF((s) => ({ ...s, kpis: s.kpis.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
    const numeric = (s) => (String(s).trim() !== '' && !Number.isNaN(Number(String(s).replace(/,/g, ''))) ? Number(String(s).replace(/,/g, '')) : null);
    const badPeriod = f.period_start && f.period_end && f.period_end < f.period_start;
    const weight = f.weight === '' ? 0 : Number(f.weight);
    const badWeight = Number.isNaN(weight) || weight < 0 || weight > 100;

    async function save(e) {
        e.preventDefault();
        if (badPeriod || badWeight) return;
        setBusy(true);
        try {
            const progress = Math.max(0, Math.min(100, parseInt(f.progress, 10) || 0));
            const { error } = await saveKraWithKpis({
                tenantId,
                profileId: person.id,
                createdBy: profile?.id,
                kra: { id: k?.id, title: f.title, description: f.description, weight, period_start: f.period_start, period_end: f.period_end, status: k?.status ?? 'Active' },
                kpis: f.kpis.map((x) => ({
                    id: x.id,
                    title: x.title,
                    target: x.target,
                    target_value: numeric(x.target),
                    unit: x.unit,
                    achieved: x.achieved,
                    current_value: numeric(x.achieved),
                })),
            });
            if (error) throw error;
            if (k && progress !== Number(k.progress_percent || 0)) {
                const { error: pErr } = await updateKra(k.id, { progress_percent: progress });
                if (pErr) throw pErr;
            }
            toast('success', k ? 'KRA saved.' : 'KRA added.');
            onSaved();
            onClose();
        }
        catch (err) {
            toast('danger', err?.message || 'Could not save the KRA.');
        }
        finally {
            setBusy(false);
        }
    }

    return (<Drawer open={!!value} onClose={onClose} width="max-w-2xl" title={k ? 'Edit KRA' : `New KRA for ${personName(person)}`} subtitle="A Key Result Area, how much it counts (weight), and the KPIs that measure it." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="kra-form" loading={busy} disabled={!f.title.trim() || badPeriod || badWeight}>Save KRA</Button></>}>
      <form id="kra-form" onSubmit={save} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_120px]">
          <TextField label="KRA" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={200} required placeholder="e.g. Outlet sales growth"/>
          <TextField label="Weight (%)" type="number" min={0} max={100} value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value })} placeholder="25" error={badWeight ? '0 to 100' : undefined}/>
        </div>
        <Field label="Details (optional)">
          <textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} rows={3} maxLength={4000} className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-brand focus:ring-2 focus:ring-focus-ring/30"/>
        </Field>
        <div className={cx('grid gap-4', k ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
          <TextField label="From" type="date" value={f.period_start} onChange={(e) => setF({ ...f, period_start: e.target.value })}/>
          <TextField label="To" type="date" value={f.period_end} onChange={(e) => setF({ ...f, period_end: e.target.value })} error={badPeriod ? 'Ends before it starts' : undefined}/>
          {k && <TextField label="Progress (%)" type="number" min={0} max={100} value={f.progress} onChange={(e) => setF({ ...f, progress: e.target.value })}/>}
        </div>
        <Field label="KPIs" hint="Each KPI with its target. Achieved can be filled in later.">
          <div className="space-y-2">
            <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1fr)_90px_minmax(0,1fr)_36px] gap-2 px-1 text-xs text-fg-subtle sm:grid">
              <span>KPI</span><span>Target</span><span>Unit</span><span>Achieved</span><span/>
            </div>
            {f.kpis.map((x, i) => (<div key={x.id ?? `n${i}`} className="grid grid-cols-2 gap-2 rounded-xl border border-border p-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_90px_minmax(0,1fr)_36px] sm:border-0 sm:p-0">
                <Input value={x.title} onChange={(e) => setKpi(i, { title: e.target.value })} placeholder="e.g. Monthly sales" maxLength={200} className="col-span-2 sm:col-span-1"/>
                <Input value={x.target} onChange={(e) => setKpi(i, { target: e.target.value })} placeholder="Target" maxLength={100}/>
                <Input value={x.unit} onChange={(e) => setKpi(i, { unit: e.target.value })} placeholder="₹, %, nos" maxLength={30}/>
                <Input value={x.achieved} onChange={(e) => setKpi(i, { achieved: e.target.value })} placeholder="Achieved" maxLength={100}/>
                <button type="button" onClick={() => setF((s) => ({ ...s, kpis: s.kpis.filter((_, j) => j !== i) }))} className="flex items-center justify-center rounded-lg p-2 text-fg-subtle hover:bg-danger-surface hover:text-danger-text" aria-label="Remove KPI"><Trash2 className="size-4"/></button>
              </div>))}
            {f.kpis.length < 30 && <Button type="button" size="sm" variant="ghost" icon={<Plus className="size-4"/>} onClick={() => setF((s) => ({ ...s, kpis: [...s.kpis, blankKpi()] }))}>Add a KPI</Button>}
          </div>
        </Field>
      </form>
    </Drawer>);
}

// ───────────────────────────── copy to other employees ─────────────────────────────
function CopyDrawer({ open, from, kras, people, onClose, onDone }) {
    const { profile, tenant } = useAppAuth();
    const tenantId = profile?.tenant_id ?? tenant?.id;
    const toast = useToast();
    const [search, setSearch] = useState('');
    const [sel, setSel] = useState(() => new Set());
    const [busy, setBusy] = useState(false);
    const s = search.trim().toLowerCase();
    // Same designation first: the usual case is "everyone in this role gets the same KRAs".
    const list = people
        .filter((p) => !s || `${personName(p)} ${p.employee_id ?? ''} ${p.designation ?? ''} ${p.department ?? ''}`.toLowerCase().includes(s))
        .sort((a, b) => Number(b.designation === from.designation) - Number(a.designation === from.designation) || personName(a).localeCompare(personName(b)));
    const sameRole = people.filter((p) => from.designation && p.designation === from.designation).map((p) => p.id);
    const toggle = (id) => setSel((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });

    async function copy() {
        setBusy(true);
        try {
            const { error, copied } = await copyKrasToEmployees({ tenantId, createdBy: profile?.id, fromKras: kras, toProfileIds: [...sel] });
            if (error) throw error;
            toast('success', `Copied ${kras.length} KRA${kras.length === 1 ? '' : 's'} to ${sel.size} employee${sel.size === 1 ? '' : 's'} (${copied} added).`);
            setSel(new Set());
            onDone();
            onClose();
        }
        catch (err) {
            toast('danger', err?.message || 'Could not copy the KRAs.');
            onDone();
        }
        finally {
            setBusy(false);
        }
    }

    return (<Drawer open={open} onClose={onClose} title="Copy KRAs to other employees" subtitle={`Adds ${personName(from)}'s ${kras.length} KRA${kras.length === 1 ? '' : 's'} and their KPIs (targets only, progress starts at 0) to each person you tick. Their existing KRAs stay.`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!sel.size} onClick={() => void copy()}>Copy to {sel.size || ''} {sel.size === 1 ? 'employee' : 'employees'}</Button></>}>
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle"/>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" className="pl-9"/>
        </div>
        {sameRole.length > 0 && <Button size="sm" variant="secondary" onClick={() => setSel(new Set(sameRole))}>Tick everyone who is a {from.designation} ({sameRole.length})</Button>}
        <div className="divide-y divide-border rounded-xl border border-border">
          {list.map((p) => (<label key={p.id} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-bg-subtle">
              <input type="checkbox" className="size-4 accent-[var(--cc-brand)]" checked={sel.has(p.id)} onChange={() => toggle(p.id)}/>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-fg">{personName(p)}</span>
                <span className="block truncate text-xs text-fg-muted">{[p.employee_id, p.designation, p.department].filter(Boolean).join(' · ')}</span>
              </span>
            </label>))}
          {!list.length && <p className="p-3 text-sm text-fg-muted">Nobody matches.</p>}
        </div>
      </div>
    </Drawer>);
}

