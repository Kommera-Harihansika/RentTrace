import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { currentUser, isStaff, requireRole } from '../lib/auth.js';
import { many, one, tx } from '../lib/db.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { imageUpload, storeImages } from '../lib/upload.js';
import { audit, getEquipment, imagesFor, notify, withSignedUrls } from '../domain/common.js';
import * as compose from '../memory/composer.js';

const uuid = z.string().uuid();

type Damage = {
  id: string;
  shop_id: string;
  equipment_id: string;
  inspection_id: string;
  booking_id: string | null;
  location: string;
  description: string;
  severity: string;
  status: string;
  source: string;
  ai_confidence: number | null;
  verification_notes: string | null;
  estimated_cost: number | null;
  is_demo: boolean;
  verified_at: string | null;
};

export function damageRoutes(deps: AppDeps) {
  const r = Router();
  const { db, memory } = deps;

  r.get('/', async (req, res) => {
    const user = currentUser(req);
    const q = z.object({ status: z.string().optional() }).parse(req.query);
    const statuses = q.status ? q.status.split(',').map((s) => z.enum(['pre_existing', 'suspected_new', 'verified_new', 'rejected', 'repaired']).parse(s)) : null;
    const rows = await many(
      db,
      `select d.*, e.asset_code, e.name as equipment_name from public.damage_records d join public.equipment e on e.id = d.equipment_id
       left join public.bookings b on b.id = d.booking_id
       where d.shop_id = $1 and ($2::text[] is null or d.status::text = any($2)) and ($3::uuid is null or b.customer_id = $3)
       order by d.created_at desc limit 200`,
      [user.shopId, statuses, isStaff(user) ? null : user.id],
    );
    res.json({ damage: rows });
  });

  /**
   * Human verification of a possible new damage finding. This is the "learning from verified
   * outcomes" step: the decision is written to the item's Hindsight memory.
   */
  r.post('/:id/verify', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const input = z
      .object({
        decision: z.enum(['verified_new', 'rejected', 'pre_existing']),
        notes: z.string().trim().min(3, 'Explain the decision in a few words').max(2000),
        severity: z.enum(['minor', 'moderate', 'major', 'critical']).optional(),
        estimated_cost: z.coerce.number().min(0).max(10_000_000).nullish(),
      })
      .parse(req.body);
    const result = await tx(db, async (c) => {
      const d = await one<Damage>(c, 'select * from public.damage_records where id = $1 and shop_id = $2 for update', [id, user.shopId]);
      if (!d) throw notFound('Damage record');
      if (d.status !== 'suspected_new') throw conflict(`This finding already has a decision (${d.status.replace('_', ' ')}).`);
      const updated = await one<Damage>(
        c,
        `update public.damage_records set status = $2, verification_notes = $3, severity = coalesce($4, severity), estimated_cost = $5,
           verified_by = $6, verified_at = now() where id = $1 returning *`,
        [id, input.decision, input.notes, input.severity ?? null, input.estimated_cost ?? null, user.id],
      );
      const eq = await getEquipment(c, d.equipment_id, user.shopId, { includeDeleted: true });
      const memId = await memory.record(c, {
        shopId: user.shopId,
        equipmentId: eq.id,
        eventType: input.decision === 'rejected' ? 'damage_rejected' : 'damage_verified',
        sourceTable: 'damage_records',
        sourceId: id,
        content: compose.damageDecision(eq, updated!, input.decision, updated!.verified_at!),
        context: 'human-verified inspection outcome',
        tags: ['verified', 'damage', input.decision, ...(d.source === 'ai_suggestion' ? ['ai_feedback'] : [])],
        occurredAt: updated!.verified_at!,
        metadata: { damage_record_id: id, inspection_id: d.inspection_id, decision: input.decision, ...(d.booking_id ? { booking_id: d.booking_id } : {}) },
        isDemo: d.is_demo,
      });
      if (input.decision === 'verified_new' && d.booking_id) {
        const b = await one<{ customer_id: string }>(c, 'select customer_id from public.bookings where id = $1', [d.booking_id]);
        if (b) {
          await notify(c, {
            shopId: user.shopId,
            recipientId: b.customer_id,
            type: 'damage_verified',
            title: `Staff recorded new damage on ${eq.name}`,
            body: `${updated!.location}: ${updated!.description}. You can review the evidence and raise a dispute from your dashboard.`,
            entityTable: 'damage_records',
            entityId: id,
          });
        }
      }
      await notify(c, { shopId: user.shopId, type: 'damage_verified', title: `${eq.asset_code}: finding marked ${input.decision.replace('_', ' ')}`, entityTable: 'damage_records', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'damage.verify', entityTable: 'damage_records', entityId: id, details: { decision: input.decision } });
      return { damage: updated, memId };
    });
    const memoryResult = await memory.flush([result.memId]);
    res.json({ damage: result.damage, memory: memoryResult });
  });

  return r;
}

export function repairRoutes(deps: AppDeps) {
  const r = Router();
  const { db, memory, storage } = deps;
  r.use(requireRole('admin', 'staff'));

  r.get('/', async (req, res) => {
    const user = currentUser(req);
    const q = z.object({ status: z.enum(['open', 'in_progress', 'completed', 'cancelled']).optional(), equipment_id: uuid.optional() }).parse(req.query);
    const rows = await many(
      db,
      `select r.*, e.asset_code, e.name as equipment_name from public.repair_records r join public.equipment e on e.id = r.equipment_id
       where r.shop_id = $1 and ($2::text is null or r.status::text = $2) and ($3::uuid is null or r.equipment_id = $3) order by r.started_at desc limit 200`,
      [user.shopId, q.status ?? null, q.equipment_id ?? null],
    );
    res.json({ repairs: rows });
  });

  r.get('/:id', async (req, res) => {
    const user = currentUser(req);
    const rep = await one(db, `select r.*, e.asset_code, e.name as equipment_name from public.repair_records r join public.equipment e on e.id = r.equipment_id where r.id = $1 and r.shop_id = $2`, [uuid.parse(req.params.id), user.shopId]);
    if (!rep) throw notFound('Repair');
    const images = await imagesFor(db, { repairId: String(rep.id) });
    res.json({ repair: rep, images: await withSignedUrls(storage, images) });
  });

  r.post('/', async (req, res) => {
    const user = currentUser(req);
    const input = z
      .object({
        equipment_id: uuid,
        damage_record_id: uuid.nullish(),
        fault: z.string().trim().min(3).max(1000),
        vendor: z.string().trim().max(120).nullish(),
        cost: z.coerce.number().min(0).max(10_000_000).default(0),
      })
      .parse(req.body);
    const rep = await tx(db, async (c) => {
      const eq = await getEquipment(c, input.equipment_id, user.shopId, { forUpdate: true });
      if (eq.status === 'rented') throw conflict('The item is currently rented out.');
      if (input.damage_record_id) {
        const d = await one(c, 'select 1 from public.damage_records where id = $1 and equipment_id = $2', [input.damage_record_id, eq.id]);
        if (!d) throw notFound('Damage record for this item');
      }
      const row = await one(
        c,
        `insert into public.repair_records (shop_id, equipment_id, damage_record_id, fault, vendor, cost, status, created_by, is_demo)
         values ($1,$2,$3,$4,$5,$6,'in_progress',$7,$8) returning *`,
        [user.shopId, eq.id, input.damage_record_id ?? null, input.fault, input.vendor ?? null, input.cost, user.id, eq.is_demo],
      );
      await c.query(`update public.equipment set status = 'under_repair' where id = $1`, [eq.id]);
      await notify(c, { shopId: user.shopId, type: 'repair_update', title: `${eq.asset_code} sent for repair`, body: input.fault, entityTable: 'repair_records', entityId: String(row!.id) });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'repair.create', entityTable: 'repair_records', entityId: String(row!.id) });
      return row;
    });
    res.status(201).json({ repair: rep });
  });

  r.post('/:id/images', imageUpload, async (req, res) => {
    const user = currentUser(req);
    const rep = await one<{ id: string; equipment_id: string; is_demo: boolean }>(db, 'select id, equipment_id, is_demo from public.repair_records where id = $1 and shop_id = $2', [uuid.parse(req.params.id), user.shopId]);
    if (!rep) throw notFound('Repair');
    const saved = await storeImages(db, storage, req, { shopId: user.shopId, equipmentId: rep.equipment_id, kind: 'repair', repairId: rep.id, uploadedBy: user.id, isDemo: rep.is_demo });
    res.status(201).json({ images: await withSignedUrls(storage, saved as { storage_path: string }[]) });
  });

  /** Completing a repair records a verified outcome in the item's memory (repair effectiveness). */
  r.post('/:id/complete', async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const input = z
      .object({
        work_performed: z.string().trim().min(3).max(2000),
        cost: z.coerce.number().min(0).max(10_000_000),
        outcome: z.enum(['fixed', 'partially_fixed', 'not_fixed']),
        condition_after: z.enum(['excellent', 'good', 'fair', 'poor', 'damaged']),
        make_available: z.boolean().default(true),
      })
      .parse(req.body);
    const result = await tx(db, async (c) => {
      const rep = await one<{ id: string; equipment_id: string; status: string; damage_record_id: string | null; is_demo: boolean }>(
        c,
        'select * from public.repair_records where id = $1 and shop_id = $2 for update',
        [id, user.shopId],
      );
      if (!rep) throw notFound('Repair');
      if (rep.status === 'completed' || rep.status === 'cancelled') throw conflict(`Repair is already ${rep.status}.`);
      const updated = await one<{
        id: string; fault: string; work_performed: string; vendor: string | null; cost: number; outcome: string; condition_after: string;
        started_at: string; completed_at: string; damage_record_id: string | null;
      }>(
        c,
        `update public.repair_records set status = 'completed', work_performed = $2, cost = $3, outcome = $4, condition_after = $5, completed_at = now()
         where id = $1 returning *`,
        [id, input.work_performed, input.cost, input.outcome, input.condition_after],
      );
      if (rep.damage_record_id && input.outcome !== 'not_fixed') {
        await c.query(`update public.damage_records set status = 'repaired', repaired_by_repair_id = $2 where id = $1 and status in ('verified_new','pre_existing')`, [rep.damage_record_id, id]);
      }
      const eq = await getEquipment(c, rep.equipment_id, user.shopId, { forUpdate: true });
      const nextStatus = input.make_available && input.outcome !== 'not_fixed' ? 'available' : 'under_repair';
      await c.query('update public.equipment set status = $2, condition = $3 where id = $1', [eq.id, nextStatus, input.condition_after]);
      const prior = await one<{ n: number }>(c, `select count(*)::int as n from public.repair_records where equipment_id = $1 and status = 'completed' and id <> $2`, [eq.id, id]);
      const memId = await memory.record(c, {
        shopId: user.shopId,
        equipmentId: eq.id,
        eventType: 'repair_completed',
        sourceTable: 'repair_records',
        sourceId: id,
        content: compose.repairCompleted(eq, updated!, prior?.n ?? 0),
        context: 'verified repair outcome',
        tags: ['repair', 'verified', input.outcome],
        occurredAt: updated!.completed_at,
        metadata: { repair_id: id, ...(rep.damage_record_id ? { damage_record_id: rep.damage_record_id } : {}) },
        isDemo: rep.is_demo,
      });
      await notify(c, { shopId: user.shopId, type: 'repair_update', title: `${eq.asset_code} repair completed (${input.outcome.replace('_', ' ')})`, entityTable: 'repair_records', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'repair.complete', entityTable: 'repair_records', entityId: id, details: { outcome: input.outcome } });
      return { repair: updated, memId };
    });
    const memoryResult = await memory.flush([result.memId]);
    res.json({ repair: result.repair, memory: memoryResult });
  });

  r.post('/:id/cancel', async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const out = await tx(db, async (c) => {
      const rep = await one<{ status: string; equipment_id: string }>(c, 'select * from public.repair_records where id = $1 and shop_id = $2 for update', [id, user.shopId]);
      if (!rep) throw notFound('Repair');
      if (rep.status === 'completed') throw conflict('Completed repairs cannot be cancelled.');
      if (!isStaff(user)) throw forbidden();
      await c.query(`update public.equipment set status = 'available' where id = $1 and status = 'under_repair'`, [rep.equipment_id]);
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'repair.cancel', entityTable: 'repair_records', entityId: id });
      return one(c, `update public.repair_records set status = 'cancelled' where id = $1 returning *`, [id]);
    });
    res.json({ repair: out });
  });

  return r;
}
