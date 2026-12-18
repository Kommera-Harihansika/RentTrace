import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { currentUser, isStaff, requireRole, type AuthUser } from '../lib/auth.js';
import { many, one, tx, type Queryable } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { imageUpload, storeImages } from '../lib/upload.js';
import { audit, getEquipment, imagesFor, notify, withSignedUrls } from '../domain/common.js';
import * as compose from '../memory/composer.js';
import { renterPhotosFor } from './renter-photos.js';

const uuid = z.string().uuid();

type Dispute = {
  id: string;
  shop_id: string;
  booking_id: string;
  equipment_id: string;
  customer_id: string;
  damage_record_id: string | null;
  reason: string;
  status: string;
  is_demo: boolean;
};

async function loadDispute(q: Queryable, id: string, user: AuthUser, forUpdate = false) {
  const d = await one<Dispute>(q, `select * from public.disputes where id = $1 and shop_id = $2 ${forUpdate ? 'for update' : ''}`, [id, user.shopId]);
  if (!d) throw notFound('Dispute');
  if (!isStaff(user) && d.customer_id !== user.id) throw forbidden();
  return d;
}

export function disputeRoutes(deps: AppDeps) {
  const r = Router();
  const { db, memory, storage } = deps;

  r.get('/', async (req, res) => {
    const user = currentUser(req);
    const rows = await many(
      db,
      `select d.*, e.asset_code, e.name as equipment_name, p.full_name as customer_name, dr.location as damage_location, dr.description as damage_description
       from public.disputes d join public.equipment e on e.id = d.equipment_id join public.profiles p on p.id = d.customer_id
       left join public.damage_records dr on dr.id = d.damage_record_id
       where d.shop_id = $1 and ($2::uuid is null or d.customer_id = $2) order by d.created_at desc limit 200`,
      [user.shopId, isStaff(user) ? null : user.id],
    );
    res.json({ disputes: rows });
  });

  r.post('/', requireRole('customer', 'admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const input = z
      .object({
        booking_id: uuid,
        damage_record_id: uuid.nullish(),
        reason: z.string().trim().min(3).max(200),
        customer_statement: z.string().trim().min(10, 'Please describe your side in at least a sentence').max(4000),
      })
      .parse(req.body);
    const d = await tx(db, async (c) => {
      const b = await one<{ id: string; customer_id: string; equipment_id: string; status: string; is_demo: boolean }>(c, 'select * from public.bookings where id = $1 and shop_id = $2', [input.booking_id, user.shopId]);
      if (!b) throw notFound('Booking');
      if (!isStaff(user) && b.customer_id !== user.id) throw forbidden('You can only dispute your own rentals.');
      if (!['returned', 'completed', 'issued'].includes(b.status)) throw conflict('Disputes can be raised for issued or returned rentals.');
      if (input.damage_record_id) {
        const dmg = await one(c, 'select 1 from public.damage_records where id = $1 and booking_id = $2', [input.damage_record_id, b.id]);
        if (!dmg) throw badRequest('That damage record is not part of this rental.');
      }
      const open = await one(c, `select 1 from public.disputes where booking_id = $1 and coalesce(damage_record_id::text,'') = coalesce($2::text,'') and status in ('open','under_review')`, [b.id, input.damage_record_id ?? null]);
      if (open) throw conflict('A dispute about this is already open.');
      const row = await one<Dispute>(
        c,
        `insert into public.disputes (shop_id, booking_id, equipment_id, customer_id, damage_record_id, reason, customer_statement, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
        [user.shopId, b.id, b.equipment_id, b.customer_id, input.damage_record_id ?? null, input.reason, input.customer_statement, b.is_demo],
      );
      const eq = await getEquipment(c, b.equipment_id, user.shopId, { includeDeleted: true });
      await notify(c, { shopId: user.shopId, type: 'dispute_opened', title: `Dispute opened for ${eq.asset_code}`, body: input.reason, entityTable: 'disputes', entityId: row!.id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'dispute.open', entityTable: 'disputes', entityId: row!.id });
      return row;
    });
    res.status(201).json({ dispute: d });
  });

  /** Evidence review: dispute + before/after inspections with photos + the item's recalled memory. */
  r.get('/:id', async (req, res) => {
    const user = currentUser(req);
    const d = await loadDispute(db, uuid.parse(req.params.id), user);
    const eq = await getEquipment(db, d.equipment_id, user.shopId, { includeDeleted: true });
    const [detail, damage, inspections, evidence] = await Promise.all([
      one(db, `select d.*, p.full_name as customer_name, b.start_date, b.end_date, b.status as booking_status from public.disputes d join public.profiles p on p.id = d.customer_id join public.bookings b on b.id = d.booking_id where d.id = $1`, [d.id]),
      d.damage_record_id ? one(db, 'select * from public.damage_records where id = $1', [d.damage_record_id]) : Promise.resolve(null),
      many<{ id: string; type: string; status: string; condition: string | null; notes: string | null; created_at: string; ai_result: unknown }>(
        db,
        `select id, type, status, condition, notes, created_at, ai_result from public.inspections where booking_id = $1 order by created_at`,
        [d.booking_id],
      ),
      imagesFor(db, { disputeId: d.id }),
    ]);
    const inspectionsWithImages = await Promise.all(
      inspections.map(async (i) => ({
        ...i,
        ai_result: isStaff(user) ? i.ai_result : undefined,
        images: await withSignedUrls(storage, await imagesFor(db, { inspectionId: i.id })),
        damages: await many(db, 'select id, location, description, severity, status, source, ai_confidence, verification_notes from public.damage_records where inspection_id = $1', [i.id]),
      })),
    );
    const recall = isStaff(user)
      ? await memory.recall(eq, `Dispute review for ${eq.asset_code}: was "${(damage as { location?: string } | null)?.location ?? d.reason}" recorded before this rental? List earlier damage, inspections and verified outcomes.`)
      : null;
    res.json({
      dispute: detail,
      renter_photos: await renterPhotosFor(db, storage, d.booking_id),
      equipment: { id: eq.id, asset_code: eq.asset_code, name: eq.name },
      damage,
      inspections: inspectionsWithImages,
      evidence: await withSignedUrls(storage, evidence),
      memory: recall,
    });
  });

  r.post('/:id/images', imageUpload, async (req, res) => {
    const user = currentUser(req);
    const d = await loadDispute(db, uuid.parse(req.params.id), user);
    if (!['open', 'under_review'].includes(d.status)) throw conflict('Dispute is closed.');
    const saved = await storeImages(db, storage, req, { shopId: user.shopId, equipmentId: d.equipment_id, kind: 'dispute', disputeId: d.id, uploadedBy: user.id, isDemo: d.is_demo });
    res.status(201).json({ images: await withSignedUrls(storage, saved as { storage_path: string }[]) });
  });

  r.post('/:id/review', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const out = await tx(db, async (c) => {
      const d = await loadDispute(c, id, user, true);
      if (d.status !== 'open') throw conflict(`Dispute is ${d.status.replace(/_/g, ' ')}.`);
      const row = await one(c, `update public.disputes set status = 'under_review' where id = $1 returning *`, [id]);
      await notify(c, { shopId: user.shopId, recipientId: d.customer_id, type: 'dispute_updated', title: 'Your dispute is under review', entityTable: 'disputes', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'dispute.review', entityTable: 'disputes', entityId: id });
      return row;
    });
    res.json({ dispute: out });
  });

  r.post('/:id/withdraw', async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const out = await tx(db, async (c) => {
      const d = await loadDispute(c, id, user, true);
      if (d.customer_id !== user.id) throw forbidden('Only the customer can withdraw a dispute.');
      if (!['open', 'under_review'].includes(d.status)) throw conflict('Dispute is closed.');
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'dispute.withdraw', entityTable: 'disputes', entityId: id });
      return one(c, `update public.disputes set status = 'withdrawn' where id = $1 returning *`, [id]);
    });
    res.json({ dispute: out });
  });

  /** Final decision — administrators only. The outcome is retained as a verified memory. */
  r.post('/:id/resolve', requireRole('admin'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const input = z
      .object({
        status: z.enum(['resolved_customer_favor', 'resolved_shop_favor', 'resolved_partial']),
        admin_decision: z.string().trim().min(10).max(4000),
        amount_charged: z.coerce.number().min(0).max(10_000_000).nullish(),
        damage_outcome: z.enum(['keep', 'mark_pre_existing', 'reject']).default('keep'),
      })
      .parse(req.body);
    const result = await tx(db, async (c) => {
      const d = await loadDispute(c, id, user, true);
      if (!['open', 'under_review'].includes(d.status)) throw conflict('Dispute is already closed.');
      const updated = await one<Dispute & { admin_decision: string; amount_charged: number | null; decided_at: string }>(
        c,
        `update public.disputes set status = $2, admin_decision = $3, amount_charged = $4, decided_by = $5, decided_at = now() where id = $1 returning *`,
        [id, input.status, input.admin_decision, input.status === 'resolved_customer_favor' ? 0 : input.amount_charged ?? null, user.id],
      );
      if (d.damage_record_id && input.damage_outcome !== 'keep') {
        await c.query(
          `update public.damage_records set status = $2, verification_notes = coalesce(verification_notes,'') || $3, verified_by = $4, verified_at = now() where id = $1`,
          [d.damage_record_id, input.damage_outcome === 'reject' ? 'rejected' : 'pre_existing', ` | Dispute ${id.slice(0, 8)}: ${input.admin_decision}`, user.id],
        );
      }
      const eq = await getEquipment(c, d.equipment_id, user.shopId, { includeDeleted: true });
      const memId = await memory.record(c, {
        shopId: user.shopId,
        equipmentId: eq.id,
        eventType: 'dispute_resolved',
        sourceTable: 'disputes',
        sourceId: id,
        content: compose.disputeResolved(eq, updated!, updated!.decided_at) + (input.damage_outcome !== 'keep' ? ` The related damage record was re-classified as ${input.damage_outcome === 'reject' ? 'not genuine' : 'pre-existing'}.` : ''),
        context: 'administrator dispute decision',
        tags: ['dispute', 'verified', input.status],
        occurredAt: updated!.decided_at,
        metadata: { dispute_id: id, booking_id: d.booking_id, ...(d.damage_record_id ? { damage_record_id: d.damage_record_id } : {}) },
        isDemo: d.is_demo,
      });
      await notify(c, { shopId: user.shopId, recipientId: d.customer_id, type: 'dispute_updated', title: 'Your dispute has been resolved', body: input.admin_decision, entityTable: 'disputes', entityId: id });
      await notify(c, { shopId: user.shopId, type: 'dispute_updated', title: `Dispute for ${eq.asset_code} resolved`, entityTable: 'disputes', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'dispute.resolve', entityTable: 'disputes', entityId: id, details: { status: input.status } });
      return { dispute: updated, memId };
    });
    const memoryResult = await memory.flush([result.memId]);
    res.json({ dispute: result.dispute, memory: memoryResult });
  });

  return r;
}
