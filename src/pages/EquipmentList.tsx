import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, Plus, Search } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { addDays, label, money, todayIso } from '../lib/format';
import { calculateCharges } from '@shared/pricing';
import { Badge, Button, DemoTag, EmptyState, ErrorState, Field, Input, Modal, Notice, PageHeader, Select, Spinner, Textarea, useAction } from '../components/ui';

export interface EquipmentItem {
  id: string; asset_code: string; name: string; category: string; brand: string | null; model: string | null; serial_number: string | null; description: string | null;
  daily_rate: number; deposit: number; status: string; condition: string; accessories: string[]; is_demo: boolean;
  cover_url?: string | null; open_alerts?: number; repair_count?: number; rental_count?: number; available_for_range?: boolean; memory_bank_id?: string | null;
}

export function EquipmentForm({ initial, onClose, onSaved }: { initial?: EquipmentItem; onClose: () => void; onSaved: (id: string) => void }) {
  const [f, setF] = useState({
    asset_code: initial?.asset_code ?? '', name: initial?.name ?? '', category: initial?.category ?? 'camera', brand: initial?.brand ?? '', model: initial?.model ?? '',
    serial_number: initial?.serial_number ?? '', description: initial?.description ?? '', daily_rate: String(initial?.daily_rate ?? ''), deposit: String(initial?.deposit ?? '0'),
    condition: initial?.condition ?? 'good', accessories: (initial?.accessories ?? []).join(', '),
  });
  const act = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = () =>
    act.run('save', async () => {
      const body = { ...f, daily_rate: Number(f.daily_rate), deposit: Number(f.deposit || 0), accessories: f.accessories.split(',').map((s) => s.trim()).filter(Boolean), brand: f.brand || null, model: f.model || null, serial_number: f.serial_number || null, description: f.description || null };
      const r = initial ? await api.patch<{ equipment: { id: string } }>(`/equipment/${initial.id}`, body) : await api.post<{ equipment: { id: string } }>('/equipment', body);
      onSaved(r.equipment.id);
    });
  return (
    <Modal open onClose={onClose} title={initial ? `Edit ${initial.asset_code}` : 'Register a physical item'} wide>
      {!initial && <Notice className="mb-4">Each physical unit gets its own asset code and its own memory — register two identical cameras as CAM001 and CAM002.</Notice>}
      {act.error && <div className="mb-3"><ErrorState message={act.error} /></div>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Asset code" hint="e.g. CAM001"><Input value={f.asset_code} onChange={set('asset_code')} className="font-mono uppercase" /></Field>
        <Field label="Name"><Input value={f.name} onChange={set('name')} /></Field>
        <Field label="Category"><Input value={f.category} onChange={set('category')} /></Field>
        <Field label="Brand"><Input value={f.brand} onChange={set('brand')} /></Field>
        <Field label="Model"><Input value={f.model} onChange={set('model')} /></Field>
        <Field label="Serial number"><Input value={f.serial_number} onChange={set('serial_number')} /></Field>
        <Field label="Daily rate"><Input type="number" min="0" value={f.daily_rate} onChange={set('daily_rate')} /></Field>
        <Field label="Deposit"><Input type="number" min="0" value={f.deposit} onChange={set('deposit')} /></Field>
        <Field label="Condition"><Select value={f.condition} onChange={set('condition')}>{['excellent', 'good', 'fair', 'poor', 'damaged'].map((c) => <option key={c} value={c}>{label(c)}</option>)}</Select></Field>
        <Field label="Standard accessories" hint="Comma separated"><Input value={f.accessories} onChange={set('accessories')} /></Field>
        <div className="sm:col-span-2"><Field label="Description"><Textarea value={f.description} onChange={set('description')} /></Field></div>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={!!act.busy} disabled={!f.asset_code || !f.name || f.daily_rate === ''} onClick={save}>{initial ? 'Save changes' : 'Register item'}</Button>
      </div>
    </Modal>
  );
}

export function BookingModal({ item, onClose, onBooked }: { item: EquipmentItem; onClose: () => void; onBooked: () => void }) {
  const { me, shop } = useAuth();
  const [start, setStart] = useState(todayIso());
  const [end, setEnd] = useState(addDays(todayIso(), 2));
  const [notes, setNotes] = useState('');
  const [customer, setCustomer] = useState('');
  const staff = me?.role !== 'customer';
  const customers = useAsync(() => (staff ? api.get<{ users: { id: string; full_name: string; email: string }[] }>('/users?role=customer') : Promise.resolve({ users: [] })), [staff]);
  const act = useAction();
  const preview = (() => {
    try {
      return end >= start ? calculateCharges(item.daily_rate, item.deposit, start, end) : null;
    } catch {
      return null;
    }
  })();
  return (
    <Modal open onClose={onClose} title={`Book ${item.name}`}>
      {act.error && <div className="mb-3"><ErrorState message={act.error} /></div>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Start date"><Input type="date" min={todayIso()} value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="End date"><Input type="date" min={start} value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        {staff && (
          <div className="sm:col-span-2">
            <Field label="Customer"><Select value={customer} onChange={(e) => setCustomer(e.target.value)}><option value="">Select a customer…</option>{customers.data?.users.map((u) => <option key={u.id} value={u.id}>{u.full_name || u.email}</option>)}</Select></Field>
          </div>
        )}
        <div className="sm:col-span-2"><Field label="Notes (optional)"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field></div>
      </div>
      {preview ? (
        <div className="mt-4 rounded-lg bg-slate-50 p-3 text-sm">
          <div className="flex justify-between"><span>{preview.days} day(s) × {money(item.daily_rate, shop?.currency)}</span><span>{money(preview.rental, shop?.currency)}</span></div>
          <div className="flex justify-between text-slate-500"><span>Refundable deposit</span><span>{money(preview.deposit, shop?.currency)}</span></div>
          <div className="mt-1 flex justify-between border-t border-slate-200 pt-1 font-semibold"><span>Total</span><span>{money(preview.total, shop?.currency)}</span></div>
        </div>
      ) : (
        <p className="mt-3 text-sm text-red-600">End date must be on or after the start date.</p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="teal" loading={!!act.busy} disabled={!preview || (staff && !customer)} onClick={() => act.run('book', async () => { await api.post('/bookings', { equipment_id: item.id, start_date: start, end_date: end, notes: notes || null, customer_id: staff ? customer : undefined }); onBooked(); })}>
          Request booking
        </Button>
      </div>
    </Modal>
  );
}

export default function EquipmentList() {
  const { me } = useAuth();
  const staff = me?.role !== 'customer';
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const qs = new URLSearchParams({ ...(search ? { search } : {}), ...(from && to ? { from, to } : {}) }).toString();
  const { data, error, loading, reload } = useAsync(() => api.get<{ equipment: EquipmentItem[] }>(`/equipment${qs ? `?${qs}` : ''}`), [qs]);
  useRealtime(['equipment', 'bookings'], reload, 'equipment');
  const [adding, setAdding] = useState(false);
  const [booking, setBooking] = useState<EquipmentItem | null>(null);
  const [booked, setBooked] = useState(false);
  const { shop } = useAuth();

  return (
    <>
      <PageHeader title={staff ? 'Equipment' : 'Browse equipment'} subtitle={staff ? 'Every physical unit, with its own history and memory.' : 'Pick dates to check availability.'} actions={staff && <Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add equipment</Button>} />
      {booked && <Notice tone="success" className="mb-4">Booking requested. You'll be notified when the shop approves it.</Notice>}
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <Input placeholder="Search code, name, category…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Field label="Available from"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="to"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
        {(from || to) && <Button variant="ghost" onClick={() => { setFrom(''); setTo(''); }}>Clear dates</Button>}
      </div>
      {loading && !data ? <Spinner /> : error ? <ErrorState message={error} onRetry={reload} /> : !data?.equipment.length ? (
        <EmptyState title="No equipment found" text={staff ? 'Register your first physical item.' : 'Try a different search.'} action={staff && <Button onClick={() => setAdding(true)}>Add equipment</Button>} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data.equipment.map((e) => {
            const free = e.available_for_range !== false && e.status !== 'retired';
            return (
              <div key={e.id} className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                <Link to={`/app/equipment/${e.id}`} className="relative block aspect-[16/9] bg-slate-100">
                  {e.cover_url ? <img src={e.cover_url} alt={e.name} className="h-full w-full object-cover" loading="lazy" /> : <div className="grid h-full place-items-center text-slate-300"><Camera className="h-10 w-10" /></div>}
                  <span className="absolute bottom-2 left-2 rounded bg-navy-900/90 px-2 py-0.5 font-mono text-xs text-white">{e.asset_code}</span>
                  {staff && !!e.open_alerts && <span className="absolute bottom-2 right-2 rounded-full bg-orange-500 px-2 py-0.5 text-xs font-medium text-white">{e.open_alerts} alert(s)</span>}
                </Link>
                <div className="flex flex-1 flex-col p-4">
                  <div className="flex items-start justify-between gap-2">
                    <Link to={`/app/equipment/${e.id}`} className="font-semibold text-navy-900 hover:underline">{e.name}</Link>
                    <DemoTag show={e.is_demo} />
                  </div>
                  <p className="text-sm text-slate-500">{label(e.category)}{e.brand ? ` · ${e.brand}` : ''}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {staff ? <Badge value={e.status} /> : <Badge value={free ? 'available' : 'rented'}>{free ? (from && to ? 'Free for your dates' : 'Rentable') : 'Booked for those dates'}</Badge>}
                    {staff && <Badge value="pre_existing">{e.rental_count ?? 0} rentals · {e.repair_count ?? 0} repairs</Badge>}
                  </div>
                  <div className="mt-auto flex items-center justify-between pt-4">
                    <span className="text-sm"><span className="font-semibold">{money(e.daily_rate, shop?.currency)}</span><span className="text-slate-500"> / day</span></span>
                    <Button size="sm" variant="teal" disabled={!free} onClick={() => { setBooked(false); setBooking(e); }}>Book</Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {adding && <EquipmentForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void reload(); }} />}
      {booking && <BookingModal item={booking} onClose={() => setBooking(null)} onBooked={() => { setBooking(null); setBooked(true); void reload(); }} />}
    </>
  );
}
