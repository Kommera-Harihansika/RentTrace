/**
 * Turns authoritative database records into self-contained memory statements.
 * Each statement names the physical item, the date, the source record and — critically —
 * whether a fact was VERIFIED by a human or is only an UNVERIFIED AI suggestion.
 * Customer identity is reduced to a short reference to keep personal data out of memory.
 */

export const shortId = (id: string) => id.replace(/-/g, '').slice(0, 8);
export const customerRef = (id: string) => `customer ref C-${shortId(id)}`;
const day = (d: string | Date) => new Date(d).toISOString().slice(0, 10);

interface Eq {
  asset_code: string;
  name: string;
}

export interface DamageLite {
  id: string;
  location: string;
  description: string;
  severity: string;
  status: string;
  source?: string;
  ai_confidence?: number | null;
}

const statusWords: Record<string, string> = {
  pre_existing: 'PRE-EXISTING (already recorded before this rental)',
  suspected_new: 'POSSIBLE NEW damage — UNVERIFIED, awaiting staff verification',
  verified_new: 'NEW damage VERIFIED by staff',
  rejected: 'REJECTED by staff (not real damage)',
  repaired: 'REPAIRED',
};

export function describeDamage(d: DamageLite) {
  const ai = d.source === 'ai_suggestion' ? ` [AI suggestion, confidence ${Math.round((d.ai_confidence ?? 0) * 100)}%]` : '';
  return `${d.location}: ${d.description} (severity ${d.severity}; ${statusWords[d.status] ?? d.status}; damage record ${shortId(d.id)})${ai}`;
}

export function equipmentRegistered(eq: Eq & { id: string; brand?: string | null; model?: string | null; serial_number?: string | null; accessories: string[]; condition: string }, at: string | Date) {
  return (
    `${eq.asset_code} (${eq.name}${eq.brand ? `, ${eq.brand}` : ''}${eq.model ? ` ${eq.model}` : ''}${eq.serial_number ? `, serial ${eq.serial_number}` : ''}) ` +
    `was registered as a rental item on ${day(at)} in ${eq.condition} condition. ` +
    `Standard accessories: ${eq.accessories.length ? eq.accessories.join(', ') : 'none listed'}.`
  );
}

export function inspectionRecorded(
  eq: Eq,
  ins: { id: string; type: string; condition: string | null; notes: string | null; missing_accessories: string[]; accessories_present: string[]; created_at: string | Date; booking_id: string | null },
  damages: DamageLite[],
  extra: { customerId?: string | null; aiSummary?: string | null; photoCount: number },
) {
  const kind = ins.type.replace('_', '-');
  const parts = [
    `${kind} inspection of ${eq.asset_code} (${eq.name}) on ${day(ins.created_at)} — inspection record ${shortId(ins.id)}` +
      (ins.booking_id ? `, booking ${shortId(ins.booking_id)}${extra.customerId ? ` (${customerRef(extra.customerId)})` : ''}` : '') +
      '.',
    `Overall condition graded ${ins.condition ?? 'not graded'}. ${extra.photoCount} photo(s) captured as evidence.`,
    damages.length
      ? `Damage observed: ${damages.map((d, i) => `(${i + 1}) ${describeDamage(d)}`).join('; ')}.`
      : 'No damage was observed in this inspection.',
    ins.missing_accessories.length
      ? `Missing accessories: ${ins.missing_accessories.join(', ')}.`
      : `All listed accessories present${ins.accessories_present.length ? ` (${ins.accessories_present.join(', ')})` : ''}.`,
  ];
  if (ins.notes) parts.push(`Staff notes: ${ins.notes}`);
  if (extra.aiSummary) parts.push(`AI comparison summary (unverified until staff confirm): ${extra.aiSummary}`);
  return parts.join(' ');
}

export function rentalIssued(eq: Eq, b: { id: string; customer_id: string; start_date: string; end_date: string }, at: string | Date, preInspectionId: string | null) {
  return (
    `${eq.asset_code} (${eq.name}) was issued on ${day(at)} for booking ${shortId(b.id)} to ${customerRef(b.customer_id)}, ` +
    `rental period ${b.start_date} to ${b.end_date}. ` +
    (preInspectionId ? `Condition at issue is documented by pre-rental inspection ${shortId(preInspectionId)}.` : 'No pre-rental inspection was linked.')
  );
}

export function rentalReturned(eq: Eq, b: { id: string; customer_id: string; end_date: string }, at: string | Date) {
  const late = Math.floor((new Date(day(at)).getTime() - new Date(b.end_date).getTime()) / 86400000);
  return (
    `${eq.asset_code} (${eq.name}) was returned on ${day(at)} for booking ${shortId(b.id)} by ${customerRef(b.customer_id)}` +
    (late > 0 ? `, ${late} day(s) after the agreed end date.` : ', on time.') +
    ' A post-rental inspection is required before the next rental.'
  );
}

export function damageDecision(
  eq: Eq,
  d: DamageLite & { inspection_id: string; booking_id: string | null; verification_notes: string | null; estimated_cost: number | null },
  decision: 'verified_new' | 'rejected' | 'pre_existing',
  at: string | Date,
) {
  const what = {
    verified_new: 'CONFIRMED as NEW damage that occurred during the rental',
    rejected: 'REJECTED as not genuine damage (false alarm)',
    pre_existing: 'IDENTIFIED as PRE-EXISTING damage that was already present before this rental',
  }[decision];
  return (
    `Human-verified outcome for ${eq.asset_code} (${eq.name}) on ${day(at)}: the finding "${d.location}: ${d.description}" ` +
    `(damage record ${shortId(d.id)}, from inspection ${shortId(d.inspection_id)}${d.booking_id ? `, booking ${shortId(d.booking_id)}` : ''}` +
    `${d.source === 'ai_suggestion' ? `, originally an AI suggestion at ${Math.round((d.ai_confidence ?? 0) * 100)}% confidence` : ''}) ` +
    `was ${what} by staff. Severity ${d.severity}.` +
    (d.estimated_cost ? ` Estimated repair cost ${d.estimated_cost}.` : '') +
    (d.verification_notes ? ` Verification notes: ${d.verification_notes}` : '')
  );
}

export function repairCompleted(
  eq: Eq,
  r: { id: string; fault: string; work_performed: string | null; vendor: string | null; cost: number; outcome: string; condition_after: string | null; started_at: string | Date; completed_at: string | Date; damage_record_id: string | null },
  priorRepairsForSimilarFault: number,
) {
  return (
    `Repair ${shortId(r.id)} of ${eq.asset_code} (${eq.name}) completed on ${day(r.completed_at)} (started ${day(r.started_at)}). ` +
    `Fault: ${r.fault}. Work performed: ${r.work_performed ?? 'not described'}${r.vendor ? ` by ${r.vendor}` : ''}. ` +
    `Cost ${r.cost}. Verified outcome: ${r.outcome.replace('_', ' ')}. Condition after repair: ${r.condition_after ?? 'not graded'}.` +
    (r.damage_record_id ? ` This repair addressed damage record ${shortId(r.damage_record_id)}.` : '') +
    (priorRepairsForSimilarFault > 0
      ? ` NOTE: this item had ${priorRepairsForSimilarFault} earlier repair(s) recorded before this one — check whether the same fault is recurring.`
      : '')
  );
}

export function maintenanceCompleted(eq: Eq, m: { id: string; kind: string; notes: string | null; performed_at: string | Date; next_due_at: string | null }) {
  return (
    `Maintenance ${shortId(m.id)} on ${eq.asset_code} (${eq.name}) on ${day(m.performed_at)}: ${m.kind}.` +
    (m.notes ? ` Notes: ${m.notes}.` : '') +
    (m.next_due_at ? ` Next maintenance due ${m.next_due_at}.` : '')
  );
}

export function disputeResolved(
  eq: Eq,
  d: { id: string; booking_id: string; customer_id: string; reason: string; status: string; admin_decision: string; amount_charged: number | null; damage_record_id: string | null },
  at: string | Date,
) {
  const outcome = d.status.replace('resolved_', '').replace('_', ' ');
  return (
    `Dispute ${shortId(d.id)} about ${eq.asset_code} (${eq.name}), booking ${shortId(d.booking_id)} (${customerRef(d.customer_id)}), ` +
    `was resolved by an administrator on ${day(at)} in ${outcome}. Reason raised: ${d.reason}. ` +
    `Admin decision: ${d.admin_decision}.` +
    (d.amount_charged ? ` Amount charged: ${d.amount_charged}.` : ' No charge applied.') +
    (d.damage_record_id ? ` Related damage record ${shortId(d.damage_record_id)}.` : '')
  );
}

export function renterEvidence(
  eq: Eq,
  b: { id: string; customer_id: string },
  phase: 'pickup' | 'return',
  photos: Array<{ caption: string | null }>,
  totalForPhase: number,
  at: string | Date,
) {
  const captions = photos.map((p) => p.caption).filter(Boolean);
  return (
    `Renter-submitted evidence for ${eq.asset_code} (${eq.name}): ${customerRef(b.customer_id)} uploaded ${photos.length} ${phase} photo(s) ` +
    `for booking ${shortId(b.id)} on ${day(at)} (${totalForPhase} ${phase} photo(s) in total for this rental).` +
    (captions.length ? ` Renter notes: ${captions.join('; ')}.` : '') +
    ` These photos were taken by the customer and are NOT a staff inspection; staff should compare them with the ${phase === 'pickup' ? 'pre-rental' : 'post-rental'} inspection.`
  );
}
