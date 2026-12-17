import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, Brain, ListChecks } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, label, money } from '../lib/format';
import { Badge, Button, Card, DemoTag, ErrorState, Field, Input, Modal, Notice, PageHeader, Select, Spinner, Table, Td, Textarea, useAction } from '../components/ui';
import { ConnectionDot } from '../components/Layout';

interface Booking {
  id: string; equipment_id: string; asset_code: string; equipment_name: string; customer_name: string; customer_email: string;
  start_date: string; end_date: string; status: string; total_amount: number; amount_paid: number; payment_status: string;
  pre_inspection_id: string | null; post_inspection_id: string | null; post_inspection_status: string | null; is_demo: boolean; rental_days: number;
}

interface Brief {
  equipment: { asset_code: string; name: string };
  mode: 'groq' | 'reflection_only' | 'database_only';
  briefing: { risk_level: string; alerts: { severity: string; message: string; citations: string[] }[]; inspection_checklist: string[]; recurring_patterns: string[]; repair_effectiveness: string[] } | null;
  reflection: { status: string; text: string | null; structured: { recurring_patterns?: string[]; repair_effectiveness?: string[]; pre_rental_checks?: string[]; risk_level?: string } | null; error?: string };
  memory: { status: string; error?: string; memories: { key: string; text: string; date: string | null; ref: { sourceTable: string; sourceId: string } | null }[] };
  facts: { key: string; text: string }[];
  error?: string;
}

/** Smart Pre-Rental Alerts — recalled + reflected memory applied to the next rental. */
export function PreRentalBrief({ bookingId, onClose }: { bookingId: string; onClose: () => void }) {
  const { data, error, loading, reload } = useAsync(() => api.get<Brief>(`/bookings/${bookingId}/pre-rental-brief`), [bookingId]);
  const refText = (key: string) => data?.memory.memories.find((m) => m.key === key)?.text ?? data?.facts.find((f) => f.key === key)?.text;
  return (
    <Modal open onClose={onClose} title={data ? `Pre-rental memory alerts · ${data.equipment.asset_code}` : 'Pre-rental memory alerts'} wide>
      {loading && <Spinner text="Recalling this item's history from Hindsight…" />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && (
        <div className="space-y-4">
          {data.memory.status !== 'ok' && <Notice tone="warn">Hindsight memory is {data.memory.status}: {data.memory.error}. Showing database records only.</Notice>}
          {data.briefing ? (
            <>
              <div className="flex items-center gap-2 text-sm">Risk level: <Badge value={data.briefing.risk_level === 'high' ? 'failed' : data.briefing.risk_level === 'medium' ? 'pending' : 'completed'}>{label(data.briefing.risk_level)}</Badge></div>
              {data.briefing.alerts.length ? (
                <ul className="space-y-2">
                  {data.briefing.alerts.map((a, i) => (
                    <li key={i} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
                      <div className="flex gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" /><span>{a.message}</span></div>
                      {a.citations.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1 pl-6">{a.citations.map((c) => <span key={c} title={refText(c)} className="cursor-help rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-600 ring-1 ring-slate-200">{c}</span>)}</div>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <Notice tone="success">No warnings from this item's history.</Notice>
              )}
              {data.briefing.inspection_checklist.length > 0 && (
                <div>
                  <h4 className="mb-1 flex items-center gap-1.5 text-sm font-semibold"><ListChecks className="h-4 w-4" /> Inspect before handover</h4>
                  <ul className="list-disc space-y-1 pl-6 text-sm text-slate-700">{data.briefing.inspection_checklist.map((c) => <li key={c}>{c}</li>)}</ul>
                </div>
              )}
            </>
          ) : (
            <Notice tone="warn">AI briefing unavailable{data.error ? ` (${data.error})` : ''}. Use the reflection and recalled memories below.</Notice>
          )}
          <div className="rounded-lg border border-navy-100 bg-navy-50/50 p-3">
            <h4 className="mb-1 flex items-center gap-1.5 text-sm font-semibold text-navy-900"><Brain className="h-4 w-4" /> Hindsight reflection</h4>
            {data.reflection.status === 'ok' ? (
              <>
                <p className="whitespace-pre-line text-sm text-slate-700">{data.reflection.text}</p>
                {data.reflection.structured?.recurring_patterns?.length ? <p className="mt-2 text-sm"><b>Recurring:</b> {data.reflection.structured.recurring_patterns.join('; ')}</p> : null}
                {data.reflection.structured?.repair_effectiveness?.length ? <p className="mt-1 text-sm"><b>Repairs:</b> {data.reflection.structured.repair_effectiveness.join('; ')}</p> : null}
              </>
            ) : (
              <p className="text-sm text-slate-500">Reflection {data.reflection.status}: {data.reflection.error}</p>
            )}
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer font-medium text-slate-700">Recalled memories ({data.memory.memories.length}) and database facts ({data.facts.length})</summary>
            <ul className="mt-2 space-y-1.5">
              {[...data.memory.memories, ...data.facts].map((m) => <li key={m.key} className="text-slate-600"><span className="mr-1 font-mono text-xs text-teal-700">{m.key}</span>{m.text}</li>)}
            </ul>
          </details>
        </div>
      )}
    </Modal>
  );
}

function PaymentModal({ booking, onClose, onDone }: { booking: Booking; onClose: () => void; onDone: () => void }) {
  const { shop } = useAuth();
  const [f, setF] = useState({ kind: 'rental', amount: String(Math.max(0, booking.total_amount - booking.amount_paid)), method: 'upi', reference: '' });
  const act = useAction();
  return (
    <Modal open onClose={onClose} title={`Record payment · ${booking.asset_code}`}>
      <p className="mb-4 text-sm text-slate-600">Total {money(booking.total_amount, shop?.currency)} · paid {money(booking.amount_paid, shop?.currency)}</p>
      {act.error && <div className="mb-3"><ErrorState message={act.error} /></div>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Type"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{['rental', 'deposit', 'damage_charge', 'refund'].map((k) => <option key={k} value={k}>{label(k)}</option>)}</Select></Field>
        <Field label="Amount"><Input type="number" min="1" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Method"><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{['upi', 'cash', 'card', 'bank_transfer', 'other'].map((k) => <option key={k} value={k}>{label(k)}</option>)}</Select></Field>
        <Field label="Reference (optional)"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
      </div>
      <p className="mt-3 text-xs text-slate-500">RentTrace records payments taken at the counter; it does not process cards.</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={!!act.busy} onClick={() => act.run('pay', async () => { await api.post(`/bookings/${booking.id}/payments`, { ...f, amount: Number(f.amount), reference: f.reference || null }); onDone(); })}>Save payment</Button>
      </div>
    </Modal>
  );
}

export default function Bookings() {
  const { shop } = useAuth();
  const nav = useNavigate();
  const [status, setStatus] = useState('');
  const { data, error, loading, reload } = useAsync(() => api.get<{ bookings: Booking[] }>(`/bookings${status ? `?status=${status}` : ''}`), [status]);
  const rt = useRealtime(['bookings', 'inspections'], reload, 'bookings');
  const act = useAction();
  const [pay, setPay] = useState<Booking | null>(null);
  const [reject, setReject] = useState<Booking | null>(null);
  const [reason, setReason] = useState('');
  const [brief, setBrief] = useState<string | null>(null);

  const call = (b: Booking, action: string) => act.run(`${action}-${b.id}`, async () => { await api.post(`/bookings/${b.id}/${action}`); await reload(); });
  const inspect = (b: Booking, type: 'pre_rental' | 'post_rental') =>
    act.run(`${type}-${b.id}`, async () => {
      const r = await api.post<{ inspection: { id: string } }>('/inspections', { equipment_id: b.equipment_id, booking_id: b.id, type });
      nav(`/app/inspections/${r.inspection.id}`);
    });

  return (
    <>
      <PageHeader
        title="Bookings"
        subtitle={<ConnectionDot state={rt} />}
        actions={
          <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-48">
            <option value="">All statuses</option>
            {['requested', 'approved', 'issued', 'returned', 'completed', 'rejected', 'cancelled'].map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </Select>
        }
      />
      {act.error && <div className="mb-4"><ErrorState message={act.error} /></div>}
      <Card>
        {loading && !data ? <Spinner /> : error ? <ErrorState message={error} onRetry={reload} /> : (
          <Table head={['Item', 'Customer', 'Dates', 'Status', 'Amount', 'Actions']} empty={!data?.bookings.length}>
            {data?.bookings.map((b) => (
              <tr key={b.id}>
                <Td><Link to={`/app/equipment/${b.equipment_id}`} className="font-medium hover:underline">{b.asset_code}</Link><div className="text-xs text-slate-500">{b.equipment_name}</div></Td>
                <Td>{b.customer_name} <DemoTag show={b.is_demo} /><div className="text-xs text-slate-500">{b.customer_email}</div></Td>
                <Td className="whitespace-nowrap">{date(b.start_date)} → {date(b.end_date)}<div className="text-xs text-slate-500">{b.rental_days} day(s)</div></Td>
                <Td><Badge value={b.status} /></Td>
                <Td className="whitespace-nowrap">{money(b.total_amount, shop?.currency)}<div><Badge value={b.payment_status} /></div></Td>
                <Td>
                  <div className="flex flex-wrap gap-1.5">
                    {b.status === 'requested' && <>
                      <Button size="sm" variant="teal" loading={act.busy === `approve-${b.id}`} onClick={() => call(b, 'approve')}>Approve</Button>
                      <Button size="sm" variant="secondary" onClick={() => { setReject(b); setReason(''); }}>Reject</Button>
                    </>}
                    {b.status === 'approved' && <>
                      <Button size="sm" variant="secondary" onClick={() => setBrief(b.id)}>Memory alerts</Button>
                      {b.pre_inspection_id
                        ? <Button size="sm" loading={act.busy === `issue-${b.id}`} onClick={() => call(b, 'issue')}>Issue</Button>
                        : <Button size="sm" loading={act.busy === `pre_rental-${b.id}`} onClick={() => inspect(b, 'pre_rental')}>Pre-rental inspection</Button>}
                    </>}
                    {b.status === 'issued' && <Button size="sm" loading={act.busy === `return-${b.id}`} onClick={() => call(b, 'return')}>Mark returned</Button>}
                    {b.status === 'returned' && (b.post_inspection_id
                      ? <Link to={`/app/inspections/${b.post_inspection_id}`}><Button size="sm">Continue inspection</Button></Link>
                      : <Button size="sm" loading={act.busy === `post_rental-${b.id}`} onClick={() => inspect(b, 'post_rental')}>Return inspection</Button>)}
                    {b.status === 'completed' && b.post_inspection_id && <Link to={`/app/inspections/${b.post_inspection_id}`}><Button size="sm" variant="ghost">Report</Button></Link>}
                    {!['rejected', 'cancelled'].includes(b.status) && <Button size="sm" variant="ghost" onClick={() => setPay(b)}>Payment</Button>}
                  </div>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {pay && <PaymentModal booking={pay} onClose={() => setPay(null)} onDone={() => { setPay(null); void reload(); }} />}
      {reject && (
        <Modal open onClose={() => setReject(null)} title={`Reject booking · ${reject.asset_code}`}>
          <Field label="Reason shown to the customer"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setReject(null)}>Cancel</Button>
            <Button variant="danger" disabled={reason.trim().length < 3} loading={act.busy === 'reject'} onClick={() => act.run('reject', async () => { await api.post(`/bookings/${reject.id}/reject`, { reason }); setReject(null); await reload(); })}>Reject booking</Button>
          </div>
        </Modal>
      )}
      {brief && <PreRentalBrief bookingId={brief} onClose={() => setBrief(null)} />}
    </>
  );
}
