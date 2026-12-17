/**
 * Synthetic demonstration data. Every row is flagged is_demo = true and shown with a "Demo data" tag.
 * Histories are written with past timestamps through the same memory composer the API uses, then
 * delivered to Hindsight, so recall works immediately after seeding.
 */
import type { Db } from '../../server/lib/db.js';
import { one } from '../../server/lib/db.js';
import type { EvidenceStorage } from '../../server/lib/storage.js';
import { evidencePath } from '../../server/lib/storage.js';
import type { MemoryService, MemoryEventType, SourceTable } from '../../server/memory/service.js';
import * as compose from '../../server/memory/composer.js';
import { calculateCharges } from '../../shared/pricing.js';
import { demoImage, type DemoView } from './demo-images.js';

export const DEMO_SHOP_SLUG = 'renttrace-demo';
export const DEMO_PASSWORD = 'RentTrace-Demo-2026!';
export const DEMO_USERS = {
  admin: { email: 'admin@renttrace.demo', name: 'Priya Sharma (Admin)', role: 'admin' as const },
  staff: { email: 'staff@renttrace.demo', name: 'Arjun Mehta (Staff)', role: 'staff' as const },
  customerA: { email: 'ananya@renttrace.demo', name: 'Ananya Rao (Customer A)', role: 'customer' as const },
  customerB: { email: 'rahul@renttrace.demo', name: 'Rahul Verma (Customer B)', role: 'customer' as const },
  customerC: { email: 'meera@renttrace.demo', name: 'Meera Iyer', role: 'customer' as const },
};

export interface SeedDeps {
  db: Db;
  storage: EvidenceStorage;
  memory: MemoryService;
  /** Creates (or finds) an auth user and returns its id. The DB trigger creates the profile. */
  createUser: (email: string, password: string, fullName: string) => Promise<string>;
  log?: (msg: string) => void;
}

const ago = (days: number, hour = 10) => {
  const d = new Date(Date.now() - days * 86_400_000);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
};
const dayAgo = (days: number) => ago(days).slice(0, 10);

type Eq = { id: string; shop_id: string; asset_code: string; name: string; accessories: string[]; daily_rate: number; deposit: number };

export async function seedDemo(deps: SeedDeps) {
  const { db, storage, memory } = deps;
  const log = deps.log ?? console.log;
  const existing = await one<{ id: string }>(db, 'select id from public.shops where slug = $1', [DEMO_SHOP_SLUG]);
  if (existing) throw new Error(`Demo shop already exists. Run with --reset to recreate it.`);

  const shop = (await one<{ id: string }>(db, `insert into public.shops (name, slug, address, phone, currency) values ('RentTrace Demo Rentals', $1, 'MG Road, Bengaluru (fictional)', '+91 00000 00000', 'INR') returning id`, [DEMO_SHOP_SLUG]))!;
  const shopId = shop.id;

  const u: Record<keyof typeof DEMO_USERS, string> = {} as never;
  for (const [key, def] of Object.entries(DEMO_USERS) as [keyof typeof DEMO_USERS, (typeof DEMO_USERS)[keyof typeof DEMO_USERS]][]) {
    const id = await deps.createUser(def.email, DEMO_PASSWORD, def.name);
    await db.query(`update public.profiles set role = $2, shop_id = $3, full_name = $4, email = $5, is_demo = true where id = $1`, [id, def.role, shopId, def.name, def.email]);
    u[key] = id;
  }
  log(`users: ${Object.values(DEMO_USERS).map((x) => x.email).join(', ')}`);

  const memIds: string[] = [];
  const remember = async (eq: Eq, eventType: MemoryEventType, sourceTable: SourceTable, sourceId: string, content: string, occurredAt: string, context: string, tags: string[] = [], metadata: Record<string, string> = {}) => {
    memIds.push(await memory.record(db, { shopId, equipmentId: eq.id, eventType, sourceTable, sourceId, content, context, tags, metadata, occurredAt, isDemo: true }));
  };

  const addEquipment = async (e: { code: string; name: string; category: string; brand: string; model: string; serial: string; rate: number; deposit: number; accessories: string[]; description: string; at: string; cover: DemoView }) => {
    const row = (await one<Eq & { created_at: string }>(
      db,
      `insert into public.equipment (shop_id, asset_code, name, category, brand, model, serial_number, description, daily_rate, deposit, accessories, created_by, is_demo, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,$13) returning *`,
      [shopId, e.code, e.name, e.category, e.brand, e.model, e.serial, e.description, e.rate, e.deposit, e.accessories, u.admin, e.at],
    ))!;
    await upload(row, 'catalog', undefined, e.cover, `${e.code} catalogue`);
    await remember(row, 'equipment_registered', 'equipment', row.id, compose.equipmentRegistered({ ...row, brand: e.brand, model: e.model, serial_number: e.serial, condition: 'good' }, e.at), e.at, 'equipment registration', ['lifecycle']);
    return row;
  };

  async function upload(eq: Eq, kind: 'catalog' | 'inspection' | 'repair', scopeId: string | undefined, view: DemoView, caption: string, at?: string) {
    const data = await demoImage(view, `${eq.asset_code} · ${caption}`);
    const path = evidencePath({ shopId, equipmentId: eq.id, scope: kind, scopeId, ext: 'jpg' });
    await storage.upload(path, data, 'image/jpeg');
    await db.query(
      `insert into public.equipment_images (shop_id, equipment_id, inspection_id, repair_id, kind, storage_path, mime_type, size_bytes, caption, uploaded_by, is_demo, created_at)
       values ($1,$2,$3,$4,$5,$6,'image/jpeg',$7,$8,$9,true,$10)`,
      [shopId, eq.id, kind === 'inspection' ? scopeId : null, kind === 'repair' ? scopeId : null, kind, path, data.length, `${caption} (demo image)`, u.staff, at ?? new Date().toISOString()],
    );
  }

  type DamageSpec = { location: string; description: string; severity?: string; status?: string; matches?: string; source?: string; confidence?: number; verifiedNote?: string };
  async function inspection(eq: Eq, type: 'intake' | 'pre_rental' | 'post_rental' | 'routine', at: string, opts: { booking?: { id: string; customer_id: string }; condition: string; notes?: string; damages?: DamageSpec[]; photos: [DemoView, string][]; missing?: string[] }) {
    const prev = await one<{ id: string }>(db, `select id from public.inspections where equipment_id = $1 and created_at < $2 order by created_at desc limit 1`, [eq.id, at]);
    const ins = (await one<{ id: string; created_at: string; type: string; condition: string; notes: string | null; booking_id: string | null; missing_accessories: string[]; accessories_present: string[]; submitted_at: string }>(
      db,
      `insert into public.inspections (shop_id, equipment_id, booking_id, type, status, condition, notes, accessories_present, missing_accessories, compared_to_inspection_id,
         ai_status, inspected_by, verified_by, verified_at, submitted_at, is_demo, created_at)
       values ($1,$2,$3,$4,'verified',$5,$6,$7,$8,$9,'not_run',$10,$10,$11,$11,true,$11) returning *`,
      [shopId, eq.id, opts.booking?.id ?? null, type, opts.condition, opts.notes ?? null, eq.accessories.filter((a) => !(opts.missing ?? []).includes(a)), opts.missing ?? [], prev?.id ?? null, u.staff, at],
    ))!;
    for (const [view, caption] of opts.photos) await upload(eq, 'inspection', ins.id, view, caption, at);
    const observed: compose.DamageLite[] = [];
    const created: Record<string, string> = {};
    for (const d of opts.damages ?? []) {
      if (d.matches) {
        const k = (await one<compose.DamageLite>(db, 'select * from public.damage_records where id = $1', [d.matches]))!;
        observed.push({ ...k, description: `${k.description} — still present, unchanged` });
        continue;
      }
      const status = d.status ?? (type === 'post_rental' ? 'suspected_new' : 'pre_existing');
      const verified = ['verified_new', 'rejected'].includes(status);
      const row = (await one<compose.DamageLite & { id: string }>(
        db,
        `insert into public.damage_records (shop_id, equipment_id, inspection_id, booking_id, location, description, severity, status, source, ai_confidence, verified_by, verified_at, verification_notes, is_demo, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true,$14) returning *`,
        [shopId, eq.id, ins.id, opts.booking?.id ?? null, d.location, d.description, d.severity ?? 'minor', status, d.source ?? 'staff', d.confidence ?? null, verified ? u.staff : null, verified ? at : null, d.verifiedNote ?? null, at],
      ))!;
      created[d.location] = row.id;
      observed.push(row);
    }
    await remember(eq, type === 'intake' ? 'condition_baseline' : 'inspection_recorded', 'inspections', ins.id,
      compose.inspectionRecorded(eq, ins, observed, { customerId: opts.booking?.customer_id, photoCount: opts.photos.length }), at, `${type.replace('_', '-')} inspection`, ['inspection', type], { inspection_id: ins.id });
    return { id: ins.id, damage: created };
  }

  async function booking(eq: Eq, customer: string, startDays: number, endDays: number, status: string, extra: { issuedAgo?: number; returnedAgo?: number; paid?: boolean } = {}) {
    const start = startDays <= 0 ? new Date(Date.now() - startDays * 86400000).toISOString().slice(0, 10) : dayAgo(startDays);
    const end = endDays <= 0 ? new Date(Date.now() - endDays * 86400000).toISOString().slice(0, 10) : dayAgo(endDays);
    const ch = calculateCharges(eq.daily_rate, eq.deposit, start, end);
    const b = (await one<{ id: string; customer_id: string; start_date: string; end_date: string }>(
      db,
      `insert into public.bookings (shop_id, equipment_id, customer_id, start_date, end_date, status, daily_rate, deposit, rental_days, rental_amount, total_amount,
         payment_status, amount_paid, approved_by, approved_at, issued_by, issued_at, returned_at, is_demo, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,true,$15) returning *`,
      [shopId, eq.id, customer, start, end, status, eq.daily_rate, eq.deposit, ch.days, ch.rental, ch.total, extra.paid ? 'paid' : 'partially_paid', extra.paid ? ch.total : ch.deposit,
        u.staff, ago(Math.max(startDays, 0) + 2), extra.issuedAgo !== undefined ? u.staff : null, extra.issuedAgo !== undefined ? ago(extra.issuedAgo, 9) : null, extra.returnedAgo !== undefined ? ago(extra.returnedAgo, 17) : null],
    ))!;
    await db.query(`insert into public.payments (shop_id, booking_id, kind, amount, method, recorded_by, is_demo, created_at) values ($1,$2,'deposit',$3,'upi',$4,true,$5)`, [shopId, b.id, ch.deposit || 1, u.staff, ago(Math.max(startDays, 0) + 1)]);
    if (extra.paid) await db.query(`insert into public.payments (shop_id, booking_id, kind, amount, method, recorded_by, is_demo, created_at) values ($1,$2,'rental',$3,'cash',$4,true,$5)`, [shopId, b.id, ch.rental, u.staff, ago(extra.returnedAgo ?? 0)]);
    return b;
  }

  const issue = async (eq: Eq, b: { id: string; customer_id: string; start_date: string; end_date: string }, at: string, preId: string) =>
    remember(eq, 'rental_issued', 'bookings', b.id, compose.rentalIssued(eq, b, at, preId), at, 'rental issued to customer', ['rental'], { booking_id: b.id });
  const returned = async (eq: Eq, b: { id: string; customer_id: string; end_date: string }, at: string) =>
    remember(eq, 'rental_returned', 'bookings', b.id, compose.rentalReturned(eq, b, at), at, 'rental returned by customer', ['rental'], { booking_id: b.id });

  // ------------------------------------------------------------- CAM001: the hero of the demo
  const camAcc = ['battery', 'charger', 'strap', 'lens cap'];
  const cam1 = await addEquipment({ code: 'CAM001', name: 'Canon EOS R6 Camera', category: 'camera', brand: 'Canon', model: 'EOS R6', serial: 'DEMO-R6-0001', rate: 1500, deposit: 10000, accessories: camAcc, description: 'Full-frame mirrorless body. Same model as CAM002, separate physical unit.', at: ago(40), cover: { kind: 'camera-side', scratch: true } });
  const intake1 = await inspection(cam1, 'intake', ago(40, 11), { condition: 'good', notes: 'Bought second-hand. Light scratch on the left side of the body.', damages: [{ location: 'left side of body', description: 'small scratch, about 1 cm long', severity: 'minor' }], photos: [[{ kind: 'camera-side', scratch: true }, 'left side'], [{ kind: 'camera-back', scratch: false, crack: false }, 'rear screen']] });
  const scratch = intake1.damage['left side of body'];
  // Customer A rents and returns with no new damage (steps 3-5).
  const bA = await booking(cam1, u.customerA, 30, 27, 'completed', { issuedAgo: 30, returnedAgo: 27, paid: true });
  const preA = await inspection(cam1, 'pre_rental', ago(30, 9), { booking: bA, condition: 'good', damages: [{ location: 'left side of body', description: '', matches: scratch }], photos: [[{ kind: 'camera-side', scratch: true }, 'left side'], [{ kind: 'camera-back', scratch: false, crack: false }, 'rear screen']] });
  await issue(cam1, bA, ago(30, 9), preA.id);
  await returned(cam1, bA, ago(27, 17));
  await inspection(cam1, 'post_rental', ago(27, 18), { booking: bA, condition: 'good', notes: 'Returned clean. Scratch unchanged; screen intact.', damages: [{ location: 'left side of body', description: '', matches: scratch }], photos: [[{ kind: 'camera-side', scratch: true }, 'left side at return'], [{ kind: 'camera-back', scratch: false, crack: false }, 'rear screen at return']] });
  // Customer B currently has it (live demo continues from "Mark returned").
  const bB = await booking(cam1, u.customerB, 2, 0, 'issued', { issuedAgo: 2 });
  const preB = await inspection(cam1, 'pre_rental', ago(2, 9), { booking: bB, condition: 'good', damages: [{ location: 'left side of body', description: '', matches: scratch }], photos: [[{ kind: 'camera-side', scratch: true }, 'left side'], [{ kind: 'camera-back', scratch: false, crack: false }, 'rear screen — intact']] });
  await issue(cam1, bB, ago(2, 9), preB.id);
  await db.query(`update public.equipment set status = 'rented' where id = $1`, [cam1.id]);

  // ------------------------------------------------------------- CAM002: identical model, separate history
  const cam2 = await addEquipment({ code: 'CAM002', name: 'Canon EOS R6 Camera', category: 'camera', brand: 'Canon', model: 'EOS R6', serial: 'DEMO-R6-0002', rate: 1500, deposit: 10000, accessories: camAcc, description: 'Same model as CAM001 — different unit, different history.', at: ago(40), cover: { kind: 'camera-side', scratch: false } });
  await inspection(cam2, 'intake', ago(40, 12), { condition: 'excellent', notes: 'Like new.', photos: [[{ kind: 'camera-side', scratch: false }, 'left side'], [{ kind: 'camera-back', scratch: false, crack: false }, 'rear screen']] });
  const bC = await booking(cam2, u.customerC, 20, 18, 'completed', { issuedAgo: 20, returnedAgo: 18, paid: true });
  const preC = await inspection(cam2, 'pre_rental', ago(20, 9), { booking: bC, condition: 'excellent', photos: [[{ kind: 'camera-side', scratch: false }, 'left side']] });
  await issue(cam2, bC, ago(20, 9), preC.id);
  await returned(cam2, bC, ago(18, 17));
  await inspection(cam2, 'post_rental', ago(18, 18), { booking: bC, condition: 'excellent', photos: [[{ kind: 'camera-side', scratch: false }, 'left side at return']] });

  // ------------------------------------------------------------- DRN001: repeat fault + repair effectiveness
  const drn = await addEquipment({ code: 'DRN001', name: 'DJI Mini 4 Pro Drone', category: 'drone', brand: 'DJI', model: 'Mini 4 Pro', serial: 'DEMO-DJI-0001', rate: 2500, deposit: 15000, accessories: ['controller', '3 batteries', 'charging hub', 'spare propellers'], description: 'Compact drone with 3-axis gimbal.', at: ago(60), cover: { kind: 'drone' } });
  await inspection(drn, 'intake', ago(60, 11), { condition: 'excellent', photos: [[{ kind: 'drone' }, 'top view']] });
  const rep1 = (await one<{ id: string; fault: string; work_performed: string; vendor: string; cost: number; outcome: string; condition_after: string; started_at: string; completed_at: string; damage_record_id: null }>(db,
    `insert into public.repair_records (shop_id, equipment_id, fault, work_performed, vendor, cost, status, outcome, condition_after, started_at, completed_at, created_by, is_demo)
     values ($1,$2,'Gimbal drifts to the left during flight','Recalibrated gimbal IMU and replaced gimbal ribbon cable','SkyFix Service Centre (fictional)',2200,'completed','fixed','good',$3,$4,$5,true) returning *`, [shopId, drn.id, ago(47), ago(45), u.staff]))!;
  await upload(drn, 'repair', rep1.id, { kind: 'drone', gimbalTape: true }, 'gimbal during repair', ago(46));
  await remember(drn, 'repair_completed', 'repair_records', rep1.id, compose.repairCompleted(drn, rep1, 0), ago(45), 'verified repair outcome', ['repair', 'verified', 'fixed']);
  const bD = await booking(drn, u.customerA, 25, 23, 'completed', { issuedAgo: 25, returnedAgo: 23, paid: true });
  const preD = await inspection(drn, 'pre_rental', ago(25, 9), { booking: bD, condition: 'good', photos: [[{ kind: 'drone' }, 'top view']] });
  await issue(drn, bD, ago(25, 9), preD.id);
  await returned(drn, bD, ago(23, 17));
  const postD = await inspection(drn, 'post_rental', ago(23, 18), { booking: bD, condition: 'fair', notes: 'Customer reported gimbal drifting again on day 2. No crash reported.', damages: [{ location: 'gimbal', description: 'gimbal drift to the left has returned — same fault as before', severity: 'moderate', status: 'verified_new', verifiedNote: 'Reproduced on test flight. Same symptom as the repair 3 weeks earlier; no impact marks, so likely a failed repair rather than misuse — no charge to customer.' }], photos: [[{ kind: 'drone', gimbalTape: true }, 'gimbal at return']] });
  const drift = postD.damage['gimbal'];
  const dDrift = (await one<compose.DamageLite & { inspection_id: string; booking_id: string | null; verification_notes: string | null; estimated_cost: number | null }>(db, 'select * from public.damage_records where id = $1', [drift]))!;
  await remember(drn, 'damage_verified', 'damage_records', drift, compose.damageDecision(drn, dDrift, 'verified_new', ago(23, 19)), ago(23, 19), 'human-verified inspection outcome', ['verified', 'damage', 'verified_new']);
  const rep2 = (await one<{ id: string; fault: string; work_performed: string; vendor: string; cost: number; outcome: string; condition_after: string; started_at: string; completed_at: string; damage_record_id: string }>(db,
    `insert into public.repair_records (shop_id, equipment_id, damage_record_id, fault, work_performed, vendor, cost, status, outcome, condition_after, started_at, completed_at, created_by, is_demo)
     values ($1,$2,$3,'Gimbal drift recurred after previous repair','Replaced gimbal motor assembly (ribbon cable alone did not fix it)','SkyFix Service Centre (fictional)',6800,'completed','partially_fixed','good',$4,$5,$6,true) returning *`, [shopId, drn.id, drift, ago(22), ago(19), u.staff]))!;
  await db.query(`update public.damage_records set status = 'repaired', repaired_by_repair_id = $2 where id = $1`, [drift, rep2.id]);
  await remember(drn, 'repair_completed', 'repair_records', rep2.id, compose.repairCompleted(drn, rep2, 1) + ' Technician note: slight drift still possible in cold weather; recheck gimbal calibration before each rental.', ago(19), 'verified repair outcome', ['repair', 'verified', 'partially_fixed']);
  const m1 = (await one<{ id: string; kind: string; notes: string; performed_at: string; next_due_at: string }>(db, `insert into public.maintenance_records (shop_id, equipment_id, kind, notes, performed_by, performed_at, next_due_at, is_demo) values ($1,$2,'Firmware update and gimbal calibration','Updated to latest firmware; calibration passed.',$3,$4,$5,true) returning *`, [shopId, drn.id, u.staff, ago(10), dayAgo(-20)]))!;
  await remember(drn, 'maintenance_completed', 'maintenance_records', m1.id, compose.maintenanceCompleted(drn, m1), ago(10), 'maintenance', ['maintenance', 'verified']);

  // ------------------------------------------------------------- LEN001
  const len = await addEquipment({ code: 'LEN001', name: 'Sigma 24-70mm f/2.8 Lens', category: 'lens', brand: 'Sigma', model: '24-70 DG DN Art', serial: 'DEMO-SIG-0001', rate: 800, deposit: 6000, accessories: ['front cap', 'rear cap', 'hood', 'pouch'], description: 'Standard zoom, RF mount.', at: ago(50), cover: { kind: 'lens' } });
  await inspection(len, 'intake', ago(50, 11), { condition: 'good', damages: [{ location: 'front element', description: 'two tiny dust specks inside, do not affect images', severity: 'minor' }], photos: [[{ kind: 'lens', dust: true }, 'front element']] });
  const m2 = (await one<{ id: string; kind: string; notes: string; performed_at: string; next_due_at: string | null }>(db, `insert into public.maintenance_records (shop_id, equipment_id, kind, notes, performed_by, performed_at, next_due_at, is_demo) values ($1,$2,'External cleaning','Cleaned barrel and front element; internal dust unchanged.',$3,$4,null,true) returning *`, [shopId, len.id, u.staff, ago(15)]))!;
  await remember(len, 'maintenance_completed', 'maintenance_records', m2.id, compose.maintenanceCompleted(len, m2), ago(15), 'maintenance', ['maintenance', 'verified']);

  // ------------------------------------------------------------- PRJ001: resolved dispute
  const prj = await addEquipment({ code: 'PRJ001', name: 'Epson EB-FH52 Projector', category: 'projector', brand: 'Epson', model: 'EB-FH52', serial: 'DEMO-EPS-0001', rate: 1200, deposit: 8000, accessories: ['remote', 'power cable', 'HDMI cable', 'carry bag'], description: 'Full HD 4000-lumen projector.', at: ago(35), cover: { kind: 'projector', dent: true } });
  const intakeP = await inspection(prj, 'intake', ago(35, 11), { condition: 'good', notes: 'Small dent on the right rear corner from previous owner.', damages: [{ location: 'right rear corner', description: 'shallow dent in housing', severity: 'minor' }], photos: [[{ kind: 'projector', dent: true }, 'right side']] });
  const bP = await booking(prj, u.customerB, 12, 10, 'completed', { issuedAgo: 12, returnedAgo: 10, paid: true });
  const preP = await inspection(prj, 'pre_rental', ago(12, 9), { booking: bP, condition: 'good', notes: 'Rushed handover — right side not photographed.', photos: [[{ kind: 'projector' }, 'front (right side not visible)']] });
  await issue(prj, bP, ago(12, 9), preP.id);
  await returned(prj, bP, ago(10, 17));
  const postP = await inspection(prj, 'post_rental', ago(10, 18), { booking: bP, condition: 'good', damages: [{ location: 'right rear corner housing', description: 'dent in housing', severity: 'minor', status: 'verified_new', verifiedNote: 'Dent visible at return; not in pre-rental photos.' }], photos: [[{ kind: 'projector', dent: true }, 'right side at return']] });
  const dentId = postP.damage['right rear corner housing'];
  const dDent = (await one<compose.DamageLite & { inspection_id: string; booking_id: string | null; verification_notes: string | null; estimated_cost: number | null }>(db, 'select * from public.damage_records where id = $1', [dentId]))!;
  await remember(prj, 'damage_verified', 'damage_records', dentId, compose.damageDecision(prj, dDent, 'verified_new', ago(10, 19)), ago(10, 19), 'human-verified inspection outcome', ['verified', 'damage', 'verified_new']);
  const disp = (await one<{ id: string; booking_id: string; customer_id: string; reason: string; status: string; admin_decision: string; amount_charged: number | null; damage_record_id: string }>(db,
    `insert into public.disputes (shop_id, booking_id, equipment_id, customer_id, damage_record_id, reason, customer_statement, status, admin_decision, amount_charged, decided_by, decided_at, is_demo, created_at)
     values ($1,$2,$3,$4,$5,'Dent was already there','The dent on the right corner was there when I collected it — I noticed it but the staff member was in a hurry.','resolved_customer_favor',
       'Intake inspection ${compose.shortId(intakeP.id)} recorded the same dent on the right rear corner. The pre-rental photos simply did not show that side. Charge withdrawn; damage re-classified as pre-existing. Lesson: always photograph all four sides before handover.',0,$6,$7,true,$8) returning *`,
    [shopId, bP.id, prj.id, u.customerB, dentId, u.admin, ago(8), ago(9)]))!;
  await db.query(`update public.damage_records set status = 'pre_existing', verification_notes = verification_notes || ' | Re-classified as pre-existing after dispute review.' where id = $1`, [dentId]);
  await remember(prj, 'dispute_resolved', 'disputes', disp.id, compose.disputeResolved(prj, disp, ago(8)) + ' The related damage record was re-classified as pre-existing.', ago(8), 'administrator dispute decision', ['dispute', 'verified', 'resolved_customer_favor']);

  await db.query(`insert into public.audit_logs (shop_id, actor_id, action, details) values ($1,$2,'demo.seed','{"synthetic":true}')`, [shopId, u.admin]);
  log(`equipment: CAM001, CAM002, DRN001, LEN001, PRJ001 · ${memIds.length} memory events queued`);

  let retained = 0;
  if (memory.enabled) {
    for (const id of memIds) if (await memory.processOne(id)) retained++;
    log(`Hindsight: ${retained}/${memIds.length} memories retained`);
  } else {
    log('Hindsight not configured: memories stay queued in memory_events (run `npm run memory:sync` later).');
  }
  return { shopId, users: u, equipment: { cam1: cam1.id, cam2: cam2.id, drn: drn.id, len: len.id, prj: prj.id }, cam1BookingB: bB.id, memories: memIds.length, retained };
}

/** Removes the demo shop and all its rows (FK-safe order). Auth users are returned for deletion by the caller. */
export async function resetDemo(db: Db): Promise<string[]> {
  const shop = await one<{ id: string }>(db, 'select id from public.shops where slug = $1', [DEMO_SHOP_SLUG]);
  if (!shop) return [];
  const users = (await db.query('select id from public.profiles where shop_id = $1', [shop.id])).rows.map((r) => r.id as string);
  for (const t of ['notifications', 'audit_logs', 'memory_events', 'payments', 'equipment_images']) await db.query(`delete from public.${t} where shop_id = $1`, [shop.id]);
  await db.query('delete from public.disputes where shop_id = $1', [shop.id]);
  await db.query('update public.repair_records set damage_record_id = null where shop_id = $1', [shop.id]);
  await db.query('update public.damage_records set matched_damage_id = null, repaired_by_repair_id = null where shop_id = $1', [shop.id]);
  await db.query('delete from public.damage_records where shop_id = $1', [shop.id]);
  for (const t of ['repair_records', 'maintenance_records']) await db.query(`delete from public.${t} where shop_id = $1`, [shop.id]);
  await db.query('update public.inspections set compared_to_inspection_id = null where shop_id = $1', [shop.id]);
  for (const t of ['inspections', 'bookings', 'equipment']) await db.query(`delete from public.${t} where shop_id = $1`, [shop.id]);
  await db.query('delete from public.profiles where shop_id = $1', [shop.id]);
  await db.query('delete from public.shops where id = $1', [shop.id]);
  return users;
}
