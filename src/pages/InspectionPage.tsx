import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { Brain, Camera, CheckCircle2, Info, Plus, ScanSearch, ShieldAlert, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, dateTime, label, short } from '../lib/format';
import { Badge, Button, Card, DemoTag, EmptyState, ErrorState, Field, Input, Modal, Notice, PageHeader, Select, Spinner, Textarea, useAction } from '../components/ui';
import { sourceLink } from './EquipmentDetail';
import { PhotoStrip } from '../components/RenterPhotos';

interface Img { id: string; url: string | null; caption: string | null; created_at: string }
interface Damage { id: string; location: string; description: string; severity: string; status: string; source: string; ai_confidence: number | null; verification_notes: string | null; created_at: string; inspection_id: string }
interface Finding { location: string; description: string; classification: 'previously_recorded' | 'possible_new' | 'uncertain'; matched_known_damage: string | null; confidence: number; severity: string; evidence: string }
interface AiResult { summary: string; image_quality: string; findings: Finding[]; known_damage_not_visible: string[]; recommendations: string[]; limitations: string[]; model: string; images_analyzed: number; damage_keys: Record<string, string>; memory_keys: Record<string, string | null>; analyzed_at: string }
interface Recall { status: string; error?: string; memories: { id: string; text: string; occurredAt: string | null; ref: { sourceTable: string; sourceId: string; eventType: string } | null }[] }
interface RenterPhotoSet { pickup: Img[]; return: Img[] }
interface Detail {
  renter_photos?: RenterPhotoSet;
  inspection: { id: string; type: string; status: string; condition: string | null; notes: string | null; accessories_present: string[]; missing_accessories: string[]; ai_status: string; ai_result: AiResult | null; ai_error: string | null; memory_context: Recall | null; booking_id: string | null; created_at: string; is_demo: boolean; equipment_id: string };
  equipment: { id: string; asset_code: string; name: string; accessories: string[]; status: string };
  booking: { id: string; customer_name: string; start_date: string; end_date: string; status: string } | null;
  images: Img[];
  damages: Damage[];
  known_damage: Damage[];
  previous: { inspection: { id: string; type: string; created_at: string; condition: string | null; notes: string | null }; images: Img[]; damages: Damage[] } | null;
}

const classTone = { previously_recorded: 'pre_existing', possible_new: 'suspected_new', uncertain: 'pending' } as const;
const classText = { previously_recorded: 'Previously recorded', possible_new: 'Possible NEW damage', uncertain: 'Uncertain' } as const;

function Gallery({ images, empty }: { images: Img[]; empty: string }) {
  const [zoom, setZoom] = useState<Img | null>(null);
  if (!images.length) return <p className="py-6 text-center text-sm text-slate-400">{empty}</p>;
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        {images.map((i) => (
          <button key={i.id} onClick={() => setZoom(i)} className="text-left">
            {i.url ? <img src={i.url} alt={i.caption ?? 'evidence'} className="aspect-[4/3] w-full rounded-lg object-cover ring-1 ring-slate-200" loading="lazy" /> : <div className="aspect-[4/3] rounded-lg bg-slate-100" />}
            {i.caption && <span className="mt-0.5 block truncate text-[11px] text-slate-500">{i.caption}</span>}
          </button>
        ))}
      </div>
      {zoom && <Modal open onClose={() => setZoom(null)} title={zoom.caption ?? 'Evidence photo'} wide>{zoom.url && <img src={zoom.url} alt="" className="w-full rounded-lg" />}<p className="mt-2 text-xs text-slate-500">Uploaded {dateTime(zoom.created_at)}</p></Modal>}
    </>
  );
}

function MemoryPanel({ recall, equipmentId }: { recall: Recall | null; equipmentId: string }) {
  if (!recall) return null;
  return (
    <Card title={<span className="flex items-center gap-2"><Brain className="h-4 w-4 text-teal-600" /> Recalled from this item's memory</span>} subtitle="Retrieved from Hindsight before this inspection">
      {recall.status !== 'ok' ? <Notice tone="warn">Memory {recall.status}{recall.error ? `: ${recall.error}` : ''}. Use the previous inspection below.</Notice> : !recall.memories.length ? <p className="text-sm text-slate-500">No history yet — this is the first record for this unit.</p> : (
        <ul className="max-h-80 space-y-2 overflow-y-auto pr-1 text-sm">
          {recall.memories.slice(0, 10).map((m, idx) => {
            const link = m.ref ? sourceLink(m.ref.sourceTable, m.ref.sourceId, equipmentId) : null;
            return (
              <li key={m.id} className="rounded-lg bg-slate-50 p-2.5">
                <span className="mr-1 font-mono text-xs font-semibold text-teal-700">M{idx + 1}</span>
                <span className="text-slate-700">{m.text}</span>
                {m.ref && <div className="mt-1 text-[11px] text-slate-500">{label(m.ref.eventType)} · {m.occurredAt ? date(m.occurredAt) : ''} {link && <Link className="text-teal-700 hover:underline" to={link}>open {m.ref.sourceTable} {short(m.ref.sourceId)}</Link>}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

interface DraftDamage { location: string; description: string; severity: string }

function DraftForm({ d, onDone }: { d: Detail; onDone: () => void }) {
  const ins = d.inspection;
  const [condition, setCondition] = useState('good');
  const [notes, setNotes] = useState('');
  const [present, setPresent] = useState<string[]>(d.equipment.accessories);
  const [stillThere, setStillThere] = useState<Record<string, boolean>>(Object.fromEntries(d.known_damage.map((k) => [k.id, true])));
  const [newDamage, setNewDamage] = useState<DraftDamage[]>([]);
  const [caption, setCaption] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const act = useAction();
  useEffect(() => setPresent(d.equipment.accessories), [d.equipment.accessories]);
  const missing = d.equipment.accessories.filter((a) => !present.includes(a));
  const isReturn = ins.type === 'post_rental';
  return (
    <Card title="Record condition" subtitle={isReturn ? 'Anything new you note is saved as POSSIBLE new damage until verified.' : 'Damage noted here is recorded as the item’s existing condition.'}>
      {act.error && <div className="mb-3"><ErrorState message={act.error} /></div>}
      <div className="space-y-5">
        <div>
          <h4 className="mb-2 text-sm font-semibold">1. Photos <span className="font-normal text-slate-500">({d.images.length} uploaded — at least one required)</span></h4>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input placeholder="Caption, e.g. 'left side', 'screen'" value={caption} onChange={(e) => setCaption(e.target.value)} />
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple hidden onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length) void act.run('up', async () => { await api.upload(`/inspections/${ins.id}/images`, files, files.map(() => caption)); setCaption(''); onDone(); });
              e.target.value = '';
            }} />
            <Button variant="teal" loading={act.busy === 'up'} onClick={() => fileRef.current?.click()} className="shrink-0"><Camera className="h-4 w-4" /> Take / upload photo</Button>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="2. Overall condition"><Select value={condition} onChange={(e) => setCondition(e.target.value)}>{['excellent', 'good', 'fair', 'poor', 'damaged'].map((c) => <option key={c} value={c}>{label(c)}</option>)}</Select></Field>
          <Field label="Notes"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" /></Field>
        </div>
        {d.equipment.accessories.length > 0 && (
          <div>
            <h4 className="mb-2 text-sm font-semibold">3. Accessories present</h4>
            <div className="flex flex-wrap gap-2">
              {d.equipment.accessories.map((a) => (
                <label key={a} className={clsx('flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm', present.includes(a) ? 'border-teal-300 bg-teal-50' : 'border-red-200 bg-red-50 text-red-700')}>
                  <input type="checkbox" checked={present.includes(a)} onChange={(e) => setPresent(e.target.checked ? [...present, a] : present.filter((x) => x !== a))} /> {a}
                </label>
              ))}
            </div>
            {missing.length > 0 && <p className="mt-1 text-xs text-red-600">Missing: {missing.join(', ')}</p>}
          </div>
        )}
        {d.known_damage.length > 0 && (
          <div>
            <h4 className="mb-2 text-sm font-semibold">4. Previously recorded damage — confirm it is unchanged</h4>
            <ul className="space-y-2">
              {d.known_damage.map((k) => (
                <li key={k.id}>
                  <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-2.5 text-sm">
                    <input type="checkbox" className="mt-1" checked={!!stillThere[k.id]} onChange={(e) => setStillThere({ ...stillThere, [k.id]: e.target.checked })} />
                    <span><b>{k.location}</b> — {k.description} <span className="text-slate-400">(recorded {date(k.created_at)})</span></span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div>
          <h4 className="mb-2 text-sm font-semibold">{d.known_damage.length ? '5.' : '4.'} {isReturn ? 'Anything new?' : 'Existing damage'}</h4>
          {newDamage.map((n, i) => (
            <div key={i} className="mb-2 grid gap-2 rounded-lg border border-slate-200 p-2.5 sm:grid-cols-[1fr_2fr_auto_auto]">
              <Input placeholder="Location" value={n.location} onChange={(e) => setNewDamage(newDamage.map((x, j) => (j === i ? { ...x, location: e.target.value } : x)))} />
              <Input placeholder="Description" value={n.description} onChange={(e) => setNewDamage(newDamage.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
              <Select value={n.severity} onChange={(e) => setNewDamage(newDamage.map((x, j) => (j === i ? { ...x, severity: e.target.value } : x)))}>{['minor', 'moderate', 'major', 'critical'].map((s) => <option key={s}>{s}</option>)}</Select>
              <Button variant="ghost" aria-label="Remove" onClick={() => setNewDamage(newDamage.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
          <Button size="sm" variant="secondary" onClick={() => setNewDamage([...newDamage, { location: '', description: '', severity: 'minor' }])}><Plus className="h-4 w-4" /> Add damage</Button>
        </div>
        <div className="flex justify-end border-t border-slate-100 pt-4">
          <Button
            loading={act.busy === 'submit'}
            disabled={!d.images.length || newDamage.some((n) => n.location.trim().length < 2 || n.description.trim().length < 2)}
            onClick={() => act.run('submit', async () => {
              await api.post(`/inspections/${ins.id}/submit`, {
                condition, notes: notes || null, accessories_present: present, missing_accessories: missing,
                damages: [...d.known_damage.filter((k) => stillThere[k.id]).map((k) => ({ location: k.location, description: k.description, severity: k.severity, matches_damage_id: k.id })), ...newDamage],
              });
              onDone();
            })}
          >
            Submit inspection
          </Button>
        </div>
      </div>
    </Card>
  );
}

function VerifyModal({ damage, onClose, onDone }: { damage: Damage; onClose: () => void; onDone: () => void }) {
  const [decision, setDecision] = useState('verified_new');
  const [notes, setNotes] = useState('');
  const [cost, setCost] = useState('');
  const act = useAction();
  return (
    <Modal open onClose={onClose} title="Verify finding">
      <Notice className="mb-4">You are the decision-maker. {damage.source === 'ai_suggestion' ? `The AI suggested this at ${Math.round((damage.ai_confidence ?? 0) * 100)}% confidence — check the item in person.` : 'Check the item in person.'} Your decision is saved to the item's memory.</Notice>
      <p className="mb-3 text-sm"><b>{damage.location}</b> — {damage.description}</p>
      {act.error && <div className="mb-3"><ErrorState message={act.error} /></div>}
      <div className="space-y-3">
        <Field label="Decision">
          <Select value={decision} onChange={(e) => setDecision(e.target.value)}>
            <option value="verified_new">Confirmed — new damage from this rental</option>
            <option value="pre_existing">Was already there (pre-existing)</option>
            <option value="rejected">Not real damage (false alarm)</option>
          </Select>
        </Field>
        <Field label="Reason / notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What did you see when you checked in person?" /></Field>
        {decision === 'verified_new' && <Field label="Estimated repair cost (optional)"><Input type="number" min="0" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button disabled={notes.trim().length < 3} loading={!!act.busy} onClick={() => act.run('v', async () => { await api.post(`/damage/${damage.id}/verify`, { decision, notes, estimated_cost: cost ? Number(cost) : null }); onDone(); })}>Save decision</Button>
      </div>
    </Modal>
  );
}

export default function InspectionPage() {
  const { id = '' } = useParams();
  const { me } = useAuth();
  const staff = me?.role !== 'customer';
  const { data, error, loading, reload } = useAsync(() => api.get<Detail>(`/inspections/${id}`), [id]);
  useRealtime(['inspections', 'damage_records'], reload, `ins-${id}`);
  const [analysis, setAnalysis] = useState<{ status: string; message?: string; error?: string } | null>(null);
  const [verify, setVerify] = useState<Damage | null>(null);
  const [nextStatus, setNextStatus] = useState('available');
  const act = useAction();
  const extraRef = useRef<HTMLInputElement>(null);
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  const ins = data.inspection;
  const ai = ins.ai_result;
  const suspected = data.damages.filter((x) => x.status === 'suspected_new');
  const knownById = Object.fromEntries([...data.known_damage, ...(data.previous?.damages ?? [])].map((k) => [k.id, k]));

  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{label(ins.type)} inspection <Badge value={ins.status} /><DemoTag show={ins.is_demo} /></span>}
        subtitle={<>
          <Link to={`/app/equipment/${data.equipment.id}`} className="font-medium text-teal-700 hover:underline">{data.equipment.asset_code} · {data.equipment.name}</Link>
          {data.booking && <> · {data.booking.customer_name} · {date(data.booking.start_date)} → {date(data.booking.end_date)}</>} · started {dateTime(ins.created_at)}
        </>}
      />
      {act.error && <div className="mb-4"><ErrorState message={act.error} /></div>}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Previous recorded condition" subtitle={data.previous ? `${label(data.previous.inspection.type)} · ${date(data.previous.inspection.created_at)} · ${label(data.previous.inspection.condition)}` : 'No earlier inspection'}>
              <Gallery images={data.previous?.images ?? []} empty="No earlier photos" />
              {data.previous?.damages.length ? <ul className="mt-3 space-y-1 text-xs text-slate-600">{data.previous.damages.map((x) => <li key={x.id}>• <b>{x.location}</b>: {x.description} <Badge value={x.status} /></li>)}</ul> : null}
            </Card>
            <Card title="Current photos" subtitle={`${data.images.length} photo(s)`} action={staff && ins.status === 'submitted' && (
              <>
                <input ref={extraRef} type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { const f = Array.from(e.target.files ?? []); if (f.length) void act.run('up2', async () => { await api.upload(`/inspections/${ins.id}/images`, f); await reload(); }); e.target.value = ''; }} />
                <Button size="sm" variant="secondary" loading={act.busy === 'up2'} onClick={() => extraRef.current?.click()}><Camera className="h-3.5 w-3.5" /> Add</Button>
              </>
            )}>
              <Gallery images={data.images} empty="No photos yet" />
            </Card>
          </div>

          {data.booking && data.renter_photos && (data.renter_photos.pickup.length > 0 || data.renter_photos.return.length > 0) && (
            <Card title="Renter's own photos" subtitle="Taken by the customer on their phone; time-stamped by the server. Compare with the staff photos above.">
              <div className="grid gap-4 md:grid-cols-2">
                <div><h4 className="mb-2 text-sm font-semibold">At pickup ({data.renter_photos.pickup.length})</h4><PhotoStrip photos={data.renter_photos.pickup} empty="No pickup photos from the renter." /></div>
                <div><h4 className="mb-2 text-sm font-semibold">At return ({data.renter_photos.return.length})</h4><PhotoStrip photos={data.renter_photos.return} empty="No return photos from the renter." /></div>
              </div>
            </Card>
          )}

          {staff && ins.status === 'draft' && <DraftForm d={data} onDone={reload} />}

          {ins.status !== 'draft' && (
            <Card title="Recorded observations">
              <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                <dt className="text-slate-500">Condition</dt><dd>{label(ins.condition)}</dd>
                <dt className="text-slate-500">Missing</dt><dd>{ins.missing_accessories.join(', ') || 'None'}</dd>
              </dl>
              {ins.notes && <p className="mt-2 text-sm text-slate-600">{ins.notes}</p>}
              {data.damages.length ? (
                <ul className="mt-4 divide-y divide-slate-100">
                  {data.damages.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-sm">
                      <div>
                        <b>{x.location}</b> — {x.description} <span className="text-xs text-slate-400">({x.severity}, {x.source === 'ai_suggestion' ? `AI suggestion ${Math.round((x.ai_confidence ?? 0) * 100)}%` : 'staff'})</span>
                        {x.verification_notes && <p className="text-xs text-slate-500">Decision note: {x.verification_notes}</p>}
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge value={x.status} />
                        {staff && x.status === 'suspected_new' && <Button size="sm" onClick={() => setVerify(x)}>Verify</Button>}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-3 text-sm text-slate-500">No new damage recorded in this inspection.</p>}
            </Card>
          )}

          {staff && ins.status !== 'draft' && (
            <Card title={<span className="flex items-center gap-2"><ScanSearch className="h-4 w-4 text-teal-600" /> Old damage vs new damage</span>} subtitle="AI compares previous photos, recorded damage and recalled memory with today's photos" action={ins.status === 'submitted' && (
              <Button variant="teal" size="sm" loading={act.busy === 'ai'} onClick={() => act.run('ai', async () => { setAnalysis(await api.post(`/inspections/${ins.id}/analyze`)); await reload(); })}>{ai ? 'Re-run analysis' : 'Run AI comparison'}</Button>
            )}>
              {analysis && analysis.status !== 'completed' && <Notice tone="warn" className="mb-3">{analysis.message}{analysis.error ? ` (${analysis.error})` : ''}</Notice>}
              {!ai && ins.ai_status !== 'completed' && !analysis && <p className="text-sm text-slate-500">{ins.ai_status === 'failed' || ins.ai_status === 'unavailable' ? `Last attempt: ${ins.ai_error}` : 'Not run yet.'}</p>}
              {ai && (
                <div className="space-y-4">
                  <div className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />AI observations are suggestions, not conclusions. Nothing is charged to a customer without a staff decision. Image quality: <b>{ai.image_quality}</b> · {ai.images_analyzed} photo(s) · {ai.model}</div>
                  <p className="text-sm text-slate-700">{ai.summary}</p>
                  <ul className="space-y-2">
                    {ai.findings.map((f, i) => {
                      const known = f.matched_known_damage ? knownById[ai.damage_keys[f.matched_known_damage]] : null;
                      return (
                        <li key={i} className={clsx('rounded-lg border p-3 text-sm', f.classification === 'possible_new' ? 'border-orange-200 bg-orange-50/50' : 'border-slate-200')}>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span><b>{f.location}</b> — {f.description}</span>
                            <Badge value={classTone[f.classification]}>{classText[f.classification]}</Badge>
                          </div>
                          <div className="mt-2 flex items-center gap-2 text-xs text-slate-500">
                            Confidence
                            <div className="h-1.5 w-28 overflow-hidden rounded-full bg-slate-200"><div className={clsx('h-full', f.confidence >= 0.75 ? 'bg-teal-600' : f.confidence >= 0.5 ? 'bg-amber-500' : 'bg-red-400')} style={{ width: `${Math.round(f.confidence * 100)}%` }} /></div>
                            {Math.round(f.confidence * 100)}%{f.evidence && <> · {f.evidence}</>}
                          </div>
                          {known && <p className="mt-1 text-xs text-slate-600">Matches record from {date(known.created_at)}: “{known.description}” — <b>do not charge for this.</b></p>}
                        </li>
                      );
                    })}
                  </ul>
                  {ai.recommendations.length > 0 && <div><h4 className="text-sm font-semibold">Recommendations</h4><ul className="mt-1 list-disc pl-5 text-sm text-slate-700">{ai.recommendations.map((r) => <li key={r}>{r}</li>)}</ul></div>}
                  {ai.limitations.length > 0 && <div className="text-xs text-slate-500"><Info className="mr-1 inline h-3.5 w-3.5" />Limitations: {ai.limitations.join(' · ')}</div>}
                </div>
              )}
            </Card>
          )}

          {staff && ins.status === 'submitted' && (
            <Card title="Close inspection">
              {suspected.length ? <Notice tone="warn">{suspected.length} possible damage finding(s) still need your decision.</Notice> : (
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Item status after inspection"><Select value={nextStatus} onChange={(e) => setNextStatus(e.target.value)}><option value="available">Available for rental</option><option value="under_repair">Needs repair</option><option value="maintenance">Maintenance</option></Select></Field>
                  <Button loading={act.busy === 'done'} onClick={() => act.run('done', async () => { await api.post(`/inspections/${ins.id}/complete`, { next_status: nextStatus }); await reload(); })}><CheckCircle2 className="h-4 w-4" /> Complete inspection</Button>
                </div>
              )}
            </Card>
          )}
          {ins.status === 'verified' && <Notice tone="success">Inspection closed and verified. Outcomes have been written to {data.equipment.asset_code}'s memory.</Notice>}
          {!staff && data.damages.some((x) => x.status === 'verified_new') && data.booking && (
            <Notice>Disagree with a recorded finding? <Link className="font-medium text-teal-700" to={`/app/disputes?booking=${data.booking.id}`}>Raise a dispute</Link> — an administrator will review the evidence.</Notice>
          )}
        </div>
        <div className="space-y-6">
          {staff ? <MemoryPanel recall={ins.memory_context} equipmentId={data.equipment.id} /> : (
            <Card title="About this report"><p className="text-sm text-slate-600">This record documents the item's condition with photos. Pre-existing damage is never attributed to you.</p></Card>
          )}
          {staff && !data.known_damage.length && !data.previous && <EmptyState title="First inspection" text="This record will become the baseline for every future comparison." />}
        </div>
      </div>
      {verify && <VerifyModal damage={verify} onClose={() => setVerify(null)} onDone={() => { setVerify(null); void reload(); }} />}
    </>
  );
}
