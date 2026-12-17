import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { Brain, CheckCircle2, CircleDashed, ClipboardCheck, Hammer, ImagePlus, MessageSquareText, Pencil, Sparkles, Trash2, TriangleAlert, Wrench } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, dateTime, label, money, short } from '../lib/format';
import { Badge, Button, Card, DemoTag, EmptyState, ErrorState, Field, Input, Modal, Notice, PageHeader, Select, Spinner, Table, Tabs, Td, Textarea, useAction } from '../components/ui';
import { BookingModal, EquipmentForm, type EquipmentItem } from './EquipmentList';

interface Detail {
  equipment: EquipmentItem & { memory_bank_id?: string | null };
  images: { id: string; url: string | null; caption: string | null }[];
  booked_ranges: { id: string; start_date: string; end_date: string; status: string }[];
  known_damage: { id: string; location: string; description: string; severity: string; status: string; created_at: string }[];
}

interface MemoryEvent { id: string; event_type: string; source_table: string; source_id: string; content: string; context: string; tags: string[]; occurred_at: string; status: string; attempts: number; last_error: string | null; retained_at: string | null; is_demo: boolean }
interface Timeline { events: MemoryEvent[]; bank: { id: string | null; memories: number | null; hindsight: { configured: boolean; ok: boolean; version?: string; error?: string } } }

const eventIcon: Record<string, typeof Brain> = {
  equipment_registered: Sparkles, condition_baseline: ClipboardCheck, inspection_recorded: ClipboardCheck, rental_issued: CircleDashed, rental_returned: CircleDashed,
  damage_verified: TriangleAlert, damage_rejected: CheckCircle2, repair_completed: Wrench, maintenance_completed: Hammer, dispute_resolved: CheckCircle2,
};

/** Link a memory's source record to the page where a human can inspect it. */
export function sourceLink(table: string, id: string, equipmentId?: string) {
  switch (table) {
    case 'inspections': return `/app/inspections/${id}`;
    case 'disputes': return `/app/disputes/${id}`;
    case 'repair_records': return '/app/repairs';
    case 'bookings': return '/app/bookings';
    default: return equipmentId ? `/app/equipment/${equipmentId}` : null;
  }
}

function MemoryTimeline({ id }: { id: string }) {
  const { me } = useAuth();
  const { data, error, loading, reload } = useAsync(() => api.get<Timeline>(`/equipment/${id}/memory/timeline`), [id]);
  useRealtime(['memory_events'], reload, `tl-${id}`);
  const act = useAction();
  if (loading && !data) return <Spinner text="Loading memory timeline…" />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  const h = data.bank.hindsight;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
        <Brain className="h-4 w-4 text-teal-600" />
        <span>Hindsight bank <code className="rounded bg-white px-1.5 py-0.5 text-xs ring-1 ring-slate-200">{data.bank.id ?? 'not created yet'}</code></span>
        <span>{data.bank.memories ?? '—'} memory units</span>
        <Badge value={h.ok ? 'completed' : 'failed'}>{h.configured ? (h.ok ? `Hindsight ${h.version ?? ''} reachable` : 'Hindsight unreachable') : 'Hindsight not configured'}</Badge>
      </div>
      {act.error && <div className="mb-3"><ErrorState message={act.error} /></div>}
      {!data.events.length ? <EmptyState title="No memories yet" text="Memories are created when the item is registered, inspected, rented, repaired or a dispute is resolved." /> : (
        <ol className="relative ml-3 border-l-2 border-slate-200">
          {data.events.map((e) => {
            const Icon = eventIcon[e.event_type] ?? Brain;
            const link = sourceLink(e.source_table, e.source_id, id);
            const verified = e.tags.includes('verified');
            return (
              <li key={e.id} className="mb-5 ml-6">
                <span className={clsx('absolute -left-[13px] grid h-6 w-6 place-items-center rounded-full ring-4 ring-white', verified ? 'bg-teal-600 text-white' : 'bg-navy-100 text-navy-700')}><Icon className="h-3.5 w-3.5" /></span>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-navy-900">{label(e.event_type)}</span>
                  <span className="text-xs text-slate-400">{dateTime(e.occurred_at)}</span>
                  {verified && <Badge value="verified">Human-verified</Badge>}
                  {e.tags.includes('possible_new_damage') && <Badge value="suspected_new">Unverified finding</Badge>}
                  <Badge value={e.status}>{e.status === 'retained' ? 'Retained in Hindsight' : e.status === 'pending' ? 'Queued for Hindsight' : `Retry pending (${e.attempts})`}</Badge>
                  <DemoTag show={e.is_demo} />
                </div>
                <p className="mt-1 text-sm text-slate-700">{e.content}</p>
                <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                  <span>Source: {e.source_table} · {short(e.source_id)}</span>
                  {link && <Link to={link} className="text-teal-700 hover:underline">Open record</Link>}
                  {e.status !== 'retained' && e.last_error && <span className="text-red-600">{e.last_error}</span>}
                  {e.status !== 'retained' && me?.role === 'admin' && (
                    <button className="font-medium text-teal-700 hover:underline" onClick={() => act.run(e.id, async () => { await api.post(`/memory/events/${e.id}/retry`); await reload(); })}>{act.busy === e.id ? 'Retrying…' : 'Retry now'}</button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

interface AskResult { answer: string | null; mode: string; confidence: string | null; citations: string[]; sources: { key: string; kind: string; text: string; date: string | null; ref: { table: string; id: string } | null }[]; memory_status: string; note: string; error?: string }

const SUGGESTIONS = ['What damage existed before the previous rental?', 'How many times has this item been repaired?', 'Has the same fault occurred again?', 'What was its condition before the last customer rented it?', 'What should staff inspect before issuing this equipment?'];

function AskMemory({ id }: { id: string }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<AskResult | null>(null);
  const act = useAction();
  const ask = (question: string) => {
    setQ(question);
    return act.run('ask', async () => setRes(await api.post<AskResult>(`/equipment/${id}/memory/ask`, { question })));
  };
  const cited = res ? res.sources.filter((s) => res.citations.includes(s.key)) : [];
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        {SUGGESTIONS.map((s) => <button key={s} onClick={() => ask(s)} className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-600 hover:border-teal-300 hover:text-teal-700">{s}</button>)}
      </div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (q.trim().length >= 3) void ask(q.trim()); }}>
        <Input placeholder="Ask this item's memory…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit" loading={act.busy === 'ask'} disabled={q.trim().length < 3}>Ask</Button>
      </form>
      {act.error && <div className="mt-3"><ErrorState message={act.error} /></div>}
      {res && (
        <div className="mt-4 space-y-3">
          {res.answer ? (
            <div className="rounded-lg border border-teal-200 bg-teal-50/60 p-4">
              <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <MessageSquareText className="h-4 w-4 text-teal-700" />
                {res.mode === 'groq_grounded' ? 'Answer from recalled memories + database records (Groq)' : 'Answer synthesised by Hindsight reflect'}
                {res.confidence && <Badge value={res.confidence === 'high' ? 'completed' : res.confidence === 'low' ? 'pending' : 'approved'}>{label(res.confidence)} confidence</Badge>}
              </div>
              <p className="whitespace-pre-line text-sm text-slate-800">{res.answer}</p>
            </div>
          ) : (
            <Notice tone="warn">{res.note}{res.error ? ` (${res.error})` : ''}</Notice>
          )}
          {res.memory_status !== 'ok' && <Notice tone="warn">Hindsight memory {res.memory_status}; only database facts were available.</Notice>}
          <div>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{cited.length ? 'References used' : 'Retrieved evidence'}</h4>
            <ul className="space-y-1.5">
              {(cited.length ? cited : res.sources).slice(0, 12).map((s) => {
                const link = s.ref ? sourceLink(s.ref.table, s.ref.id, id) : null;
                return (
                  <li key={s.key} className="rounded border border-slate-200 bg-white p-2 text-xs text-slate-600">
                    <span className="mr-1.5 font-mono font-semibold text-teal-700">{s.key}</span>
                    <span className="mr-1.5 rounded bg-slate-100 px-1 text-[10px] uppercase">{s.kind === 'memory' ? 'Hindsight' : 'Database'}</span>
                    {s.text}
                    {link && <Link to={link} className="ml-1 text-teal-700 hover:underline">→ {s.ref!.table} {short(s.ref!.id)}</Link>}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

interface ReflectResult { status: string; text: string | null; structured: { risk_level?: string; recurring_patterns?: string[]; repair_effectiveness?: string[]; pre_rental_checks?: string[]; verified_vs_unverified?: string } | null; references: { text: string; ref: { sourceTable: string; sourceId: string } | null }[]; error?: string }

function Reflection({ id }: { id: string }) {
  const [res, setRes] = useState<ReflectResult | null>(null);
  const act = useAction();
  const s = res?.structured;
  return (
    <div>
      <p className="mb-3 text-sm text-slate-600">Runs Hindsight <b>reflect</b> over this item's memory bank to find recurring damage, repairs that didn't hold, and what to check next time.</p>
      <Button variant="teal" loading={!!act.busy} onClick={() => act.run('r', async () => setRes(await api.post<ReflectResult>(`/equipment/${id}/memory/reflect`)))}><Brain className="h-4 w-4" /> Run reflection</Button>
      {act.error && <div className="mt-3"><ErrorState message={act.error} /></div>}
      {res && res.status !== 'ok' && <Notice tone="warn" className="mt-4">Reflection {res.status}: {res.error}</Notice>}
      {res?.status === 'ok' && (
        <div className="mt-4 space-y-4">
          {s?.risk_level && <div className="text-sm">Risk: <Badge value={s.risk_level === 'high' ? 'failed' : s.risk_level === 'medium' ? 'pending' : 'completed'}>{label(s.risk_level)}</Badge></div>}
          {[['Repeat damage intelligence', s?.recurring_patterns], ['Repair effectiveness', s?.repair_effectiveness], ['Pre-rental checks', s?.pre_rental_checks]].map(([t, items]) =>
            (items as string[] | undefined)?.length ? (
              <div key={t as string}><h4 className="text-sm font-semibold text-navy-900">{t as string}</h4><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-slate-700">{(items as string[]).map((i) => <li key={i}>{i}</li>)}</ul></div>
            ) : null,
          )}
          {res.text && <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700 whitespace-pre-line">{res.text}</div>}
          {res.references.length > 0 && (
            <details className="text-xs text-slate-600"><summary className="cursor-pointer font-medium">Based on {res.references.length} memories</summary>
              <ul className="mt-2 space-y-1">{res.references.map((r, i) => <li key={i}>{r.text}{r.ref && <Link className="ml-1 text-teal-700" to={sourceLink(r.ref.sourceTable, r.ref.sourceId, id) ?? '#'}>→ {r.ref.sourceTable}</Link>}</li>)}</ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

interface History {
  bookings: { id: string; customer_name: string; start_date: string; end_date: string; status: string; total_amount: number; is_demo: boolean }[];
  inspections: { id: string; type: string; status: string; condition: string | null; created_at: string; inspector_name: string | null; photo_count: number; ai_status: string }[];
  damage: { id: string; location: string; description: string; severity: string; status: string; source: string; ai_confidence: number | null; created_at: string; inspection_id: string }[];
  repairs: { id: string; fault: string; status: string; outcome: string | null; cost: number; started_at: string; completed_at: string | null }[];
  maintenance: { id: string; kind: string; notes: string | null; status: string; performed_at: string; next_due_at: string | null }[];
}

function HistoryTab({ id, kind }: { id: string; kind: 'rentals' | 'inspections' | 'repairs' }) {
  const { shop } = useAuth();
  const { data, error, loading, reload } = useAsync(() => api.get<History>(`/equipment/${id}/history`), [id]);
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  if (kind === 'rentals')
    return (
      <Table head={['Customer', 'Dates', 'Status', 'Total']} empty={!data.bookings.length}>
        {data.bookings.map((b) => <tr key={b.id}><Td>{b.customer_name} <DemoTag show={b.is_demo} /></Td><Td>{date(b.start_date)} → {date(b.end_date)}</Td><Td><Badge value={b.status} /></Td><Td>{money(b.total_amount, shop?.currency)}</Td></tr>)}
      </Table>
    );
  if (kind === 'inspections')
    return (
      <div className="space-y-6">
        <Table head={['Inspection', 'Date', 'Condition', 'Photos', 'AI', 'Status']} empty={!data.inspections.length}>
          {data.inspections.map((i) => <tr key={i.id}><Td><Link to={`/app/inspections/${i.id}`} className="font-medium hover:underline">{label(i.type)}</Link><div className="text-xs text-slate-500">{i.inspector_name}</div></Td><Td>{dateTime(i.created_at)}</Td><Td>{label(i.condition)}</Td><Td>{i.photo_count}</Td><Td><Badge value={i.ai_status === 'completed' ? 'completed' : 'pre_existing'}>{label(i.ai_status)}</Badge></Td><Td><Badge value={i.status} /></Td></tr>)}
        </Table>
        <div>
          <h3 className="mb-2 font-semibold">Damage register</h3>
          <Table head={['Location', 'Description', 'Severity', 'Origin', 'Status', 'Recorded']} empty={!data.damage.length}>
            {data.damage.map((d) => <tr key={d.id}><Td className="font-medium">{d.location}</Td><Td>{d.description}</Td><Td>{label(d.severity)}</Td><Td>{d.source === 'ai_suggestion' ? `AI (${Math.round((d.ai_confidence ?? 0) * 100)}%)` : 'Staff'}</Td><Td><Badge value={d.status} /></Td><Td><Link className="text-teal-700 hover:underline" to={`/app/inspections/${d.inspection_id}`}>{date(d.created_at)}</Link></Td></tr>)}
          </Table>
        </div>
      </div>
    );
  return (
    <div className="space-y-6">
      <Table head={['Fault', 'Started', 'Completed', 'Outcome', 'Cost', 'Status']} empty={!data.repairs.length}>
        {data.repairs.map((r) => <tr key={r.id}><Td className="font-medium">{r.fault}</Td><Td>{date(r.started_at)}</Td><Td>{date(r.completed_at)}</Td><Td>{label(r.outcome)}</Td><Td>{money(r.cost, shop?.currency)}</Td><Td><Badge value={r.status} /></Td></tr>)}
      </Table>
      <div>
        <h3 className="mb-2 font-semibold">Maintenance</h3>
        <Table head={['Work', 'Notes', 'Date', 'Next due', 'Status']} empty={!data.maintenance.length}>
          {data.maintenance.map((m) => <tr key={m.id}><Td className="font-medium">{m.kind}</Td><Td>{m.notes}</Td><Td>{date(m.performed_at)}</Td><Td>{date(m.next_due_at)}</Td><Td><Badge value={m.status} /></Td></tr>)}
        </Table>
      </div>
    </div>
  );
}

export default function EquipmentDetail() {
  const { id = '' } = useParams();
  const { me, shop } = useAuth();
  const staff = me?.role !== 'customer';
  const nav = useNavigate();
  const { data, error, loading, reload } = useAsync(() => api.get<Detail>(`/equipment/${id}`), [id]);
  useRealtime(['equipment', 'bookings', 'damage_records'], reload, `eq-${id}`);
  const [tab, setTab] = useState(staff ? 'memory' : 'overview');
  const [editing, setEditing] = useState(false);
  const [booking, setBooking] = useState(false);
  const [maint, setMaint] = useState(false);
  const [repair, setRepair] = useState(false);
  const [mForm, setMForm] = useState({ kind: '', notes: '', cost: '0', status: 'completed', next_due_at: '' });
  const [rForm, setRForm] = useState({ fault: '', vendor: '', cost: '0', damage_record_id: '' });
  const fileRef = useRef<HTMLInputElement>(null);
  const act = useAction();

  if (loading && !data) return <Spinner />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  const e = data.equipment;

  const startInspection = (type: string) => act.run('insp', async () => {
    const r = await api.post<{ inspection: { id: string } }>('/inspections', { equipment_id: id, type });
    nav(`/app/inspections/${r.inspection.id}`);
  });

  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-3"><span className="rounded bg-navy-900 px-2 py-0.5 font-mono text-base text-white">{e.asset_code}</span>{e.name}<DemoTag show={e.is_demo} /></span>}
        subtitle={`${label(e.category)}${e.brand ? ` · ${e.brand}` : ''}${e.model ? ` ${e.model}` : ''}${e.serial_number ? ` · S/N ${e.serial_number}` : ''}`}
        actions={
          <>
            {e.status !== 'retired' && <Button variant="teal" onClick={() => setBooking(true)}>Book</Button>}
            {staff && <>
              <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit</Button>
              <Button variant="secondary" loading={act.busy === 'insp'} onClick={() => startInspection('routine')}><ClipboardCheck className="h-4 w-4" /> Inspect</Button>
              <Button variant="secondary" disabled={e.status === 'rented'} onClick={() => setRepair(true)}><Wrench className="h-4 w-4" /> Repair</Button>
              <Button variant="secondary" onClick={() => setMaint(true)}><Hammer className="h-4 w-4" /> Maintenance</Button>
            </>}
            {me?.role === 'admin' && (
              <Button variant="ghost" className="text-red-600" loading={act.busy === 'del'} onClick={() => confirm(`Delete ${e.asset_code}? Items with history are retired instead, to keep the audit trail.`) && act.run('del', async () => { const r = await api.del<{ message: string }>(`/equipment/${id}`); alert(r.message); nav('/app/equipment'); })}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </>
        }
      />
      {act.error && <div className="mb-4"><ErrorState message={act.error} /></div>}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6">
          <Card title="Status">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <dt className="text-slate-500">Availability</dt><dd><Badge value={e.status} /></dd>
              <dt className="text-slate-500">Condition</dt><dd>{label(e.condition)}</dd>
              <dt className="text-slate-500">Daily rate</dt><dd>{money(e.daily_rate, shop?.currency)}</dd>
              <dt className="text-slate-500">Deposit</dt><dd>{money(e.deposit, shop?.currency)}</dd>
              <dt className="text-slate-500">Accessories</dt><dd>{e.accessories.join(', ') || '—'}</dd>
            </dl>
            {e.description && <p className="mt-3 text-sm text-slate-600">{e.description}</p>}
          </Card>
          <Card title="Known condition" subtitle="Recorded damage currently on this unit">
            {data.known_damage.length ? (
              <ul className="space-y-2 text-sm">{data.known_damage.map((d) => <li key={d.id} className="flex items-start justify-between gap-2"><span><b>{d.location}</b> — {d.description}</span><Badge value={d.status} /></li>)}</ul>
            ) : <p className="text-sm text-slate-500">No damage on record.</p>}
          </Card>
          <Card title="Booked dates">
            {data.booked_ranges.length ? <ul className="space-y-1 text-sm">{data.booked_ranges.map((b) => <li key={b.id} className="flex justify-between">{date(b.start_date)} → {date(b.end_date)} <Badge value={b.status} /></li>)}</ul> : <p className="text-sm text-slate-500">No upcoming bookings.</p>}
          </Card>
        </div>
        <div className="lg:col-span-2">
          <Card>
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                ...(staff ? [{ id: 'memory', label: 'Memory timeline' }, { id: 'ask', label: 'Ask memory' }, { id: 'reflect', label: 'Patterns' }] : []),
                { id: 'overview', label: 'Photos' },
                ...(staff ? [{ id: 'rentals', label: 'Rental history' }, { id: 'inspections', label: 'Inspections & damage' }, { id: 'repairs', label: 'Repairs & maintenance' }] : []),
              ]}
            />
            {tab === 'memory' && <MemoryTimeline id={id} />}
            {tab === 'ask' && <AskMemory id={id} />}
            {tab === 'reflect' && <Reflection id={id} />}
            {tab === 'overview' && (
              <div>
                {staff && (
                  <div className="mb-4">
                    <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(ev) => {
                      const files = Array.from(ev.target.files ?? []);
                      if (files.length) void act.run('up', async () => { await api.upload(`/equipment/${id}/images`, files); await reload(); });
                      ev.target.value = '';
                    }} />
                    <Button variant="secondary" loading={act.busy === 'up'} onClick={() => fileRef.current?.click()}><ImagePlus className="h-4 w-4" /> Upload catalogue photos</Button>
                  </div>
                )}
                {data.images.length ? (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{data.images.map((img) => <figure key={img.id}>{img.url ? <img src={img.url} alt={img.caption ?? e.name} className="aspect-[4/3] w-full rounded-lg object-cover" /> : <div className="aspect-[4/3] rounded-lg bg-slate-100" />}{img.caption && <figcaption className="mt-1 text-xs text-slate-500">{img.caption}</figcaption>}</figure>)}</div>
                ) : <EmptyState title="No photos yet" />}
              </div>
            )}
            {(tab === 'rentals' || tab === 'inspections' || tab === 'repairs') && <HistoryTab id={id} kind={tab} />}
          </Card>
        </div>
      </div>

      {editing && <EquipmentForm initial={e} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void reload(); }} />}
      {booking && <BookingModal item={e} onClose={() => setBooking(false)} onBooked={() => { setBooking(false); void reload(); }} />}
      {maint && (
        <Modal open onClose={() => setMaint(false)} title={`Maintenance · ${e.asset_code}`}>
          <div className="grid gap-3">
            <Field label="Work"><Input placeholder="e.g. Sensor cleaning" value={mForm.kind} onChange={(x) => setMForm({ ...mForm, kind: x.target.value })} /></Field>
            <Field label="Notes"><Textarea value={mForm.notes} onChange={(x) => setMForm({ ...mForm, notes: x.target.value })} /></Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Status"><Select value={mForm.status} onChange={(x) => setMForm({ ...mForm, status: x.target.value })}><option value="completed">Completed</option><option value="in_progress">In progress</option><option value="scheduled">Scheduled</option></Select></Field>
              <Field label="Cost"><Input type="number" min="0" value={mForm.cost} onChange={(x) => setMForm({ ...mForm, cost: x.target.value })} /></Field>
              <Field label="Next due"><Input type="date" value={mForm.next_due_at} onChange={(x) => setMForm({ ...mForm, next_due_at: x.target.value })} /></Field>
            </div>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setMaint(false)}>Cancel</Button>
            <Button disabled={mForm.kind.trim().length < 2} loading={act.busy === 'm'} onClick={() => act.run('m', async () => { await api.post(`/equipment/${id}/maintenance`, { ...mForm, cost: Number(mForm.cost), notes: mForm.notes || null, next_due_at: mForm.next_due_at || null }); setMaint(false); setMForm({ kind: '', notes: '', cost: '0', status: 'completed', next_due_at: '' }); await reload(); })}>Save</Button>
          </div>
        </Modal>
      )}
      {repair && (
        <Modal open onClose={() => setRepair(false)} title={`Send ${e.asset_code} for repair`}>
          <div className="grid gap-3">
            <Field label="Fault"><Textarea value={rForm.fault} onChange={(x) => setRForm({ ...rForm, fault: x.target.value })} /></Field>
            <Field label="Linked damage record (optional)">
              <Select value={rForm.damage_record_id} onChange={(x) => setRForm({ ...rForm, damage_record_id: x.target.value })}>
                <option value="">None</option>
                {data.known_damage.filter((d) => d.status !== 'suspected_new').map((d) => <option key={d.id} value={d.id}>{d.location} — {d.description}</option>)}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Vendor"><Input value={rForm.vendor} onChange={(x) => setRForm({ ...rForm, vendor: x.target.value })} /></Field>
              <Field label="Estimated cost"><Input type="number" min="0" value={rForm.cost} onChange={(x) => setRForm({ ...rForm, cost: x.target.value })} /></Field>
            </div>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRepair(false)}>Cancel</Button>
            <Button disabled={rForm.fault.trim().length < 3} loading={act.busy === 'r'} onClick={() => act.run('r', async () => { await api.post('/repairs', { equipment_id: id, fault: rForm.fault, vendor: rForm.vendor || null, cost: Number(rForm.cost), damage_record_id: rForm.damage_record_id || null }); setRepair(false); nav('/app/repairs'); })}>Create repair</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
