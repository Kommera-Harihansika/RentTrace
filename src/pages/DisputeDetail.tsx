import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Brain, Camera, Gavel } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, dateTime, label, money, short } from '../lib/format';
import { Badge, Button, Card, DemoTag, ErrorState, Field, Input, Notice, PageHeader, Select, Spinner, Textarea, useAction } from '../components/ui';
import { sourceLink } from './EquipmentDetail';
import { PhotoStrip } from '../components/RenterPhotos';

interface Img { id: string; url: string | null; caption: string | null }
interface Detail {
  renter_photos?: { pickup: Img[]; return: Img[] };
  dispute: { id: string; reason: string; customer_statement: string; status: string; admin_decision: string | null; amount_charged: number | null; decided_at: string | null; customer_name: string; start_date: string; end_date: string; customer_id: string; created_at: string; is_demo: boolean };
  equipment: { id: string; asset_code: string; name: string };
  damage: { id: string; location: string; description: string; status: string; source: string; ai_confidence: number | null; verification_notes: string | null } | null;
  inspections: { id: string; type: string; status: string; condition: string | null; notes: string | null; created_at: string; images: Img[]; damages: { id: string; location: string; description: string; status: string; source: string }[] }[];
  evidence: Img[];
  memory: { status: string; error?: string; memories: { id: string; text: string; occurredAt: string | null; ref: { sourceTable: string; sourceId: string; eventType: string } | null }[] } | null;
}

export default function DisputeDetail() {
  const { id = '' } = useParams();
  const { me, shop } = useAuth();
  const { data, error, loading, reload } = useAsync(() => api.get<Detail>(`/disputes/${id}`), [id]);
  useRealtime(['disputes'], reload, `d-${id}`);
  const act = useAction();
  const fileRef = useRef<HTMLInputElement>(null);
  const [res, setRes] = useState({ status: 'resolved_customer_favor', admin_decision: '', amount_charged: '', damage_outcome: 'keep' });
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  const d = data.dispute;
  const open = ['open', 'under_review'].includes(d.status);
  const staff = me?.role !== 'customer';
  return (
    <>
      <PageHeader title={<span className="flex items-center gap-2">Dispute · {data.equipment.asset_code} <Badge value={d.status} /><DemoTag show={d.is_demo} /></span>} subtitle={<>{data.equipment.name} · {d.customer_name} · rental {date(d.start_date)} → {date(d.end_date)} · opened {dateTime(d.created_at)}</>}
        actions={<>
          {open && (me?.id === d.customer_id || staff) && <>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { const f = Array.from(e.target.files ?? []); if (f.length) void act.run('up', async () => { await api.upload(`/disputes/${id}/images`, f); await reload(); }); e.target.value = ''; }} />
            <Button variant="secondary" loading={act.busy === 'up'} onClick={() => fileRef.current?.click()}><Camera className="h-4 w-4" /> Add evidence</Button>
          </>}
          {open && me?.id === d.customer_id && <Button variant="ghost" loading={act.busy === 'w'} onClick={() => confirm('Withdraw this dispute?') && act.run('w', async () => { await api.post(`/disputes/${id}/withdraw`); await reload(); })}>Withdraw</Button>}
          {staff && d.status === 'open' && <Button loading={act.busy === 'rv'} onClick={() => act.run('rv', async () => { await api.post(`/disputes/${id}/review`); await reload(); })}>Start review</Button>}
        </>}
      />
      {act.error && <div className="mb-4"><ErrorState message={act.error} /></div>}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Customer's statement">
            <p className="font-medium">{d.reason}</p>
            <p className="mt-1 whitespace-pre-line text-sm text-slate-700">{d.customer_statement}</p>
            {data.damage && (
              <div className="mt-4 rounded-lg bg-slate-50 p-3 text-sm">
                Disputed finding: <b>{data.damage.location}</b> — {data.damage.description} <Badge value={data.damage.status} />
                <div className="mt-1 text-xs text-slate-500">{data.damage.source === 'ai_suggestion' ? `Originally an AI suggestion (${Math.round((data.damage.ai_confidence ?? 0) * 100)}%)` : 'Recorded by staff'}{data.damage.verification_notes && ` · Staff note: ${data.damage.verification_notes}`}</div>
              </div>
            )}
            {data.evidence.length > 0 && <div className="mt-4 grid grid-cols-3 gap-2">{data.evidence.map((i) => i.url && <img key={i.id} src={i.url} alt="" className="aspect-square rounded-lg object-cover" />)}</div>}
          </Card>
          <Card title="Inspection evidence for this rental" subtitle="Photos taken before handover and after return">
            {data.inspections.length ? (
              <div className="space-y-5">
                {data.inspections.map((i) => (
                  <div key={i.id}>
                    <div className="mb-2 flex items-center justify-between text-sm"><Link to={`/app/inspections/${i.id}`} className="font-medium hover:underline">{label(i.type)} · {dateTime(i.created_at)}</Link><span className="text-slate-500">condition {label(i.condition)}</span></div>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">{i.images.map((im) => im.url && <a key={im.id} href={im.url} target="_blank" rel="noreferrer"><img src={im.url} alt={im.caption ?? ''} className="aspect-[4/3] rounded-lg object-cover ring-1 ring-slate-200" /></a>)}</div>
                    {i.damages.length > 0 && <ul className="mt-2 text-xs text-slate-600">{i.damages.map((x) => <li key={x.id}>• {x.location}: {x.description} <Badge value={x.status} /></li>)}</ul>}
                  </div>
                ))}
              </div>
            ) : <p className="text-sm text-slate-500">No inspections linked to this rental.</p>}
          </Card>
          {data.renter_photos && (
            <Card title="Renter's own photos" subtitle="Customer-taken evidence at pickup and return (server time-stamped)">
              <div className="grid gap-4 md:grid-cols-2">
                <div><h4 className="mb-2 text-sm font-semibold">At pickup ({data.renter_photos.pickup.length})</h4><PhotoStrip photos={data.renter_photos.pickup.map((p) => ({ ...p, created_at: (p as Img & { created_at?: string }).created_at ?? '' }))} empty="None." /></div>
                <div><h4 className="mb-2 text-sm font-semibold">At return ({data.renter_photos.return.length})</h4><PhotoStrip photos={data.renter_photos.return.map((p) => ({ ...p, created_at: (p as Img & { created_at?: string }).created_at ?? '' }))} empty="None." /></div>
              </div>
            </Card>
          )}
          {!open && (
            <Card title="Final decision">
              <p className="text-sm text-slate-700">{d.admin_decision}</p>
              <p className="mt-2 text-xs text-slate-500">Decided {dateTime(d.decided_at)} · amount charged {money(d.amount_charged ?? 0, shop?.currency)}</p>
            </Card>
          )}
        </div>
        <div className="space-y-6">
          {data.memory && (
            <Card title={<span className="flex items-center gap-2"><Brain className="h-4 w-4 text-teal-600" /> Item history (memory)</span>} subtitle="Was this already recorded before the rental?">
              {data.memory.status !== 'ok' ? <Notice tone="warn">Memory {data.memory.status}: {data.memory.error}</Notice> : !data.memory.memories.length ? <p className="text-sm text-slate-500">No memories recalled.</p> : (
                <ul className="max-h-[28rem] space-y-2 overflow-y-auto text-sm">
                  {data.memory.memories.slice(0, 10).map((m) => {
                    const link = m.ref ? sourceLink(m.ref.sourceTable, m.ref.sourceId, data.equipment.id) : null;
                    return <li key={m.id} className="rounded-lg bg-slate-50 p-2.5 text-slate-700">{m.text}{link && <div className="mt-1 text-[11px]"><Link className="text-teal-700 hover:underline" to={link}>{m.ref!.sourceTable} {short(m.ref!.sourceId)}</Link></div>}</li>;
                  })}
                </ul>
              )}
            </Card>
          )}
          {me?.role === 'admin' && open && (
            <Card title={<span className="flex items-center gap-2"><Gavel className="h-4 w-4" /> Admin decision</span>}>
              <div className="space-y-3">
                <Field label="Outcome"><Select value={res.status} onChange={(e) => setRes({ ...res, status: e.target.value })}><option value="resolved_customer_favor">In customer's favour</option><option value="resolved_partial">Partial</option><option value="resolved_shop_favor">In shop's favour</option></Select></Field>
                {res.status !== 'resolved_customer_favor' && <Field label="Amount to charge"><Input type="number" min="0" value={res.amount_charged} onChange={(e) => setRes({ ...res, amount_charged: e.target.value })} /></Field>}
                {data.damage && <Field label="Damage record"><Select value={res.damage_outcome} onChange={(e) => setRes({ ...res, damage_outcome: e.target.value })}><option value="keep">Keep as is</option><option value="mark_pre_existing">Re-classify as pre-existing</option><option value="reject">Mark as not genuine</option></Select></Field>}
                <Field label="Decision and reasoning"><Textarea rows={4} value={res.admin_decision} onChange={(e) => setRes({ ...res, admin_decision: e.target.value })} /></Field>
                <Button className="w-full" disabled={res.admin_decision.trim().length < 10} loading={act.busy === 'res'} onClick={() => act.run('res', async () => { await api.post(`/disputes/${id}/resolve`, { ...res, amount_charged: res.amount_charged ? Number(res.amount_charged) : null }); await reload(); })}>Resolve dispute</Button>
                <p className="text-xs text-slate-500">The outcome is stored in {data.equipment.asset_code}'s memory.</p>
              </div>
            </Card>
          )}
          {me?.role === 'staff' && open && <Notice>Only an administrator can make the final decision.</Notice>}
        </div>
      </div>
    </>
  );
}
