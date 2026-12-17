import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { currentUser, isStaff, requireRole } from '../lib/auth.js';
import { many, one, tx } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { audit, getEquipment, notify, todayIso } from '../domain/common.js';
import { calculateCharges, paymentStatusFor } from '../../shared/pricing.js';
import * as compose from '../memory/composer.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

type BookingRow = {
  id: string;
  shop_id: string;
  equipment_id: string;
  customer_id: string;
  start_date: string;
  end_date: string;
  status: string;
  total_amount: number;
  amount_paid: number;
  payment_status: string;
  is_demo: boolean;
};

export function bookingRoutes(deps: AppDeps) {
  const r = Router();
  const { db, memory } = deps;

  async function loadBooking(c: Parameters<typeof one>[0], id: string, shopId: string, forUpdate = false) {
    const b = await one<BookingRow>(c, `select * from public.bookings where id = $1 and shop_id = $2 ${forUpdate ? 'for update' : ''}`, [id, shopId]);
    if (!b) throw notFound('Booking');
    return b;
  }

  r.get('/', async (req, res) => {
    const user = currentUser(req);
    const q = z.object({ status: z.string().optional(), equipment_id: uuid.optional() }).parse(req.query);
    const statuses = q.status ? q.status.split(',').map((s) => z.enum(['requested', 'approved', 'rejected', 'issued', 'returned', 'completed', 'cancelled']).parse(s)) : null;
    const rows = await many(
      db,
      `select b.*, e.asset_code, e.name as equipment_name, p.full_name as customer_name, p.email as customer_email,
         (select i.id from public.inspections i where i.booking_id = b.id and i.type = 'pre_rental' order by i.created_at desc limit 1) as pre_inspection_id,
         (select i.id from public.inspections i where i.booking_id = b.id and i.type = 'post_rental' order by i.created_at desc limit 1) as post_inspection_id,
         (select i.status from public.inspections i where i.booking_id = b.id and i.type = 'post_rental' order by i.created_at desc limit 1) as post_inspection_status
       from public.bookings b
       join public.equipment e on e.id = b.equipment_id
       join public.profiles p on p.id = b.customer_id
       where b.shop_id = $1
         and ($2::uuid is null or b.customer_id = $2)
         and ($3::text[] is null or b.status::text = any($3))
         and ($4::uuid is null or b.equipment_id = $4)
       order by b.start_date desc, b.created_at desc limit 300`,
      [user.shopId, isStaff(user) ? null : user.id, statuses, q.equipment_id ?? null],
    );
    res.json({ bookings: rows });
  });

  r.get('/:id', async (req, res) => {
    const user = currentUser(req);
    const b = await loadBooking(db, uuid.parse(req.params.id), user.shopId);
    if (!isStaff(user) && b.customer_id !== user.id) throw forbidden();
    const [detail, payments, inspections] = await Promise.all([
      one(db, `select b.*, e.asset_code, e.name as equipment_name, p.full_name as customer_name from public.bookings b join public.equipment e on e.id = b.equipment_id join public.profiles p on p.id = b.customer_id where b.id = $1`, [b.id]),
      many(db, 'select * from public.payments where booking_id = $1 order by created_at', [b.id]),
      many(db, 'select id, type, status, condition, ai_status, created_at from public.inspections where booking_id = $1 order by created_at', [b.id]),
    ]);
    res.json({ booking: detail, payments, inspections });
  });

  // Request a booking (customers for themselves; staff may book on behalf of a customer).
  r.post('/', async (req, res) => {
    const user = currentUser(req);
    const input = z
      .object({
        equipment_id: uuid,
        start_date: isoDate,
        end_date: isoDate,
        notes: z.string().trim().max(1000).nullish(),
        customer_id: uuid.optional(),
      })
      .parse(req.body);
    if (input.end_date < input.start_date) throw badRequest('End date must be on or after the start date.');
    if (input.start_date < todayIso()) throw badRequest('Bookings cannot start in the past.');
    const customerId = isStaff(user) && input.customer_id ? input.customer_id : user.id;
    if (!isStaff(user) && input.customer_id && input.customer_id !== user.id) throw forbidden('Customers can only book for themselves.');

    const booking = await tx(db, async (c) => {
      const eq = await getEquipment(c, input.equipment_id, user.shopId);
      if (['retired'].includes(eq.status)) throw conflict('This item is not available for rental.');
      const cust = await one(c, `select 1 from public.profiles where id = $1 and shop_id = $2`, [customerId, user.shopId]);
      if (!cust) throw badRequest('Unknown customer');
      const overlap = await one(
        c,
        `select id, start_date, end_date from public.bookings where equipment_id = $1 and status in ('approved','issued')
         and daterange(start_date, end_date, '[]') && daterange($2::date, $3::date, '[]') limit 1`,
        [eq.id, input.start_date, input.end_date],
      );
      if (overlap) throw conflict(`${eq.asset_code} is already booked from ${overlap.start_date} to ${overlap.end_date}.`, { code: 'booking_overlap' });
      const charges = calculateCharges(eq.daily_rate, eq.deposit, input.start_date, input.end_date);
      if (charges.days > 365) throw badRequest('Maximum rental period is 365 days.');
      const b = await one<BookingRow>(
        c,
        `insert into public.bookings (shop_id, equipment_id, customer_id, start_date, end_date, daily_rate, deposit, rental_days, rental_amount, total_amount, notes, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
        [user.shopId, eq.id, customerId, input.start_date, input.end_date, eq.daily_rate, eq.deposit, charges.days, charges.rental, charges.total, input.notes ?? null, eq.is_demo],
      );
      await notify(c, { shopId: user.shopId, type: 'booking_requested', title: `New booking request for ${eq.asset_code}`, body: `${input.start_date} → ${input.end_date}`, entityTable: 'bookings', entityId: b!.id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'booking.request', entityTable: 'bookings', entityId: b!.id });
      return b;
    });
    res.status(201).json({ booking });
  });

  r.post('/:id/approve', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const b = await tx(db, async (c) => {
      const b = await loadBooking(c, id, user.shopId, true);
      if (b.status !== 'requested') throw conflict(`Only requested bookings can be approved (current: ${b.status}).`);
      // The exclusion constraint guarantees no overlap even if two staff approve simultaneously.
      const updated = await one<BookingRow>(c, `update public.bookings set status = 'approved', approved_by = $2, approved_at = now() where id = $1 returning *`, [id, user.id]);
      const eq = await getEquipment(c, b.equipment_id, user.shopId);
      await notify(c, { shopId: user.shopId, recipientId: b.customer_id, type: 'booking_approved', title: `Your booking for ${eq.name} was approved`, body: `${b.start_date} → ${b.end_date}`, entityTable: 'bookings', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'booking.approve', entityTable: 'bookings', entityId: id });
      return updated;
    });
    res.json({ booking: b });
  });

  r.post('/:id/reject', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
    const b = await tx(db, async (c) => {
      const b = await loadBooking(c, id, user.shopId, true);
      if (!['requested', 'approved'].includes(b.status)) throw conflict(`Cannot reject a booking that is ${b.status}.`);
      const updated = await one(c, `update public.bookings set status = 'rejected', rejection_reason = $2 where id = $1 returning *`, [id, reason]);
      await notify(c, { shopId: user.shopId, recipientId: b.customer_id, type: 'booking_rejected', title: 'Your booking request was declined', body: reason, entityTable: 'bookings', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'booking.reject', entityTable: 'bookings', entityId: id, details: { reason } });
      return updated;
    });
    res.json({ booking: b });
  });

  r.post('/:id/cancel', async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const b = await tx(db, async (c) => {
      const b = await loadBooking(c, id, user.shopId, true);
      if (!isStaff(user) && b.customer_id !== user.id) throw forbidden();
      if (!['requested', 'approved'].includes(b.status)) throw conflict(`Cannot cancel a booking that is ${b.status}.`);
      const updated = await one(c, `update public.bookings set status = 'cancelled' where id = $1 returning *`, [id]);
      await notify(c, { shopId: user.shopId, type: 'booking_requested', title: 'Booking cancelled', body: `Booking ${id.slice(0, 8)} was cancelled`, entityTable: 'bookings', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'booking.cancel', entityTable: 'bookings', entityId: id });
      return updated;
    });
    res.json({ booking: b });
  });

  // Issue: requires an approved booking AND a submitted pre-rental inspection for this booking.
  r.post('/:id/issue', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const result = await tx(db, async (c) => {
      const b = await loadBooking(c, id, user.shopId, true);
      if (b.status !== 'approved') throw conflict(`Only approved bookings can be issued (current: ${b.status}).`);
      const eq = await getEquipment(c, b.equipment_id, user.shopId, { forUpdate: true });
      if (eq.status !== 'available') throw conflict(`${eq.asset_code} is currently ${eq.status.replace('_', ' ')} and cannot be issued.`);
      const pre = await one<{ id: string }>(
        c,
        `select id from public.inspections where booking_id = $1 and type = 'pre_rental' and status in ('submitted','verified') order by created_at desc limit 1`,
        [id],
      );
      if (!pre) throw conflict('Complete the pre-rental inspection (with photos) before issuing this item.', { code: 'pre_inspection_required' });
      const updated = await one<BookingRow & { issued_at: string }>(c, `update public.bookings set status = 'issued', issued_by = $2, issued_at = now() where id = $1 returning *`, [id, user.id]);
      await c.query(`update public.equipment set status = 'rented' where id = $1`, [eq.id]);
      const memId = await memory.record(c, {
        shopId: user.shopId,
        equipmentId: eq.id,
        eventType: 'rental_issued',
        sourceTable: 'bookings',
        sourceId: id,
        content: compose.rentalIssued(eq, b, updated!.issued_at, pre.id),
        context: 'rental issued to customer',
        tags: ['rental'],
        occurredAt: updated!.issued_at,
        metadata: { booking_id: id, pre_inspection_id: pre.id },
        isDemo: b.is_demo,
      });
      await notify(c, { shopId: user.shopId, recipientId: b.customer_id, type: 'equipment_issued', title: `${eq.name} has been issued to you`, body: `Please return by ${b.end_date}.`, entityTable: 'bookings', entityId: id });
      await notify(c, { shopId: user.shopId, type: 'equipment_issued', title: `${eq.asset_code} issued`, entityTable: 'bookings', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'booking.issue', entityTable: 'bookings', entityId: id });
      return { booking: updated, memId };
    });
    const memoryResult = await memory.flush([result.memId]);
    res.json({ booking: result.booking, memory: memoryResult });
  });

  r.post('/:id/return', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const result = await tx(db, async (c) => {
      const b = await loadBooking(c, id, user.shopId, true);
      if (b.status !== 'issued') throw conflict(`Only issued bookings can be returned (current: ${b.status}).`);
      const updated = await one<BookingRow & { returned_at: string }>(c, `update public.bookings set status = 'returned', returned_at = now() where id = $1 returning *`, [id]);
      const eq = await getEquipment(c, b.equipment_id, user.shopId, { forUpdate: true });
      await c.query(`update public.equipment set status = 'inspection_pending' where id = $1`, [eq.id]);
      const memId = await memory.record(c, {
        shopId: user.shopId,
        equipmentId: eq.id,
        eventType: 'rental_returned',
        sourceTable: 'bookings',
        sourceId: id,
        content: compose.rentalReturned(eq, b, updated!.returned_at),
        context: 'rental returned by customer',
        tags: ['rental'],
        occurredAt: updated!.returned_at,
        metadata: { booking_id: id },
        isDemo: b.is_demo,
      });
      await notify(c, { shopId: user.shopId, type: 'equipment_returned', title: `${eq.asset_code} returned — inspection required`, entityTable: 'bookings', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'booking.return', entityTable: 'bookings', entityId: id });
      return { booking: updated, memId };
    });
    const memoryResult = await memory.flush([result.memId]);
    res.json({ booking: result.booking, memory: memoryResult });
  });

  r.post('/:id/payments', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const input = z
      .object({
        kind: z.enum(['rental', 'deposit', 'damage_charge', 'refund']),
        amount: z.coerce.number().positive().max(10_000_000),
        method: z.enum(['cash', 'card', 'upi', 'bank_transfer', 'other']),
        reference: z.string().trim().max(120).nullish(),
      })
      .parse(req.body);
    const result = await tx(db, async (c) => {
      const b = await loadBooking(c, id, user.shopId, true);
      if (['rejected', 'cancelled'].includes(b.status) && input.kind !== 'refund') throw conflict('Cannot record a payment on a rejected or cancelled booking.');
      const p = await one(c, `insert into public.payments (shop_id, booking_id, kind, amount, method, reference, recorded_by, is_demo) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [
        user.shopId, id, input.kind, input.amount, input.method, input.reference ?? null, user.id, b.is_demo,
      ]);
      const sums = await one<{ paid: number; refunded: number }>(
        c,
        `select coalesce(sum(amount) filter (where kind <> 'refund'), 0)::numeric as paid, coalesce(sum(amount) filter (where kind = 'refund'), 0)::numeric as refunded from public.payments where booking_id = $1`,
        [id],
      );
      const net = Math.max(0, (sums?.paid ?? 0) - (sums?.refunded ?? 0));
      const status = paymentStatusFor(b.total_amount, net, (sums?.refunded ?? 0) > 0 && net === 0);
      const updated = await one(c, `update public.bookings set amount_paid = $2, payment_status = $3 where id = $1 returning *`, [id, net, status]);
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'payment.record', entityTable: 'payments', entityId: (p as { id: string }).id, details: input });
      return { payment: p, booking: updated };
    });
    res.status(201).json(result);
  });

  return r;
}
