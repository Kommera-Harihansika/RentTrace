import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { currentUser, isStaff } from '../lib/auth.js';
import { many, one, type Queryable } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { imageUpload, storeImages } from '../lib/upload.js';
import type { EvidenceStorage } from '../lib/storage.js';
import { audit, getEquipment, notify, withSignedUrls, type ImageRow } from '../domain/common.js';
import * as compose from '../memory/composer.js';

const uuid = z.string().uuid();
const phaseSchema = z.enum(['pickup', 'return']);
export const MAX_RENTER_PHOTOS_PER_PHASE = 10;
/** How long after the item is issued (or returned) the renter may still add photos for that moment. */
export const RENTER_PHOTO_WINDOW_HOURS = 24;

type BookingRow = {
  id: string;
  shop_id: string;
  equipment_id: string;
  customer_id: string;
  status: string;
  issued_at: string | null;
  returned_at: string | null;
  is_demo: boolean;
};

/** Renter photos for one booking, grouped by phase, with short-lived signed URLs. */
export async function renterPhotosFor(q: Queryable, storage: EvidenceStorage, bookingId: string) {
  const rows = await many<ImageRow & { phase: 'pickup' | 'return' }>(
    q,
    `select * from public.equipment_images where booking_id = $1 and kind = 'renter' order by created_at`,
    [bookingId],
  );
  const signed = await withSignedUrls(storage, rows);
  return { pickup: signed.filter((r) => r.phase === 'pickup'), return: signed.filter((r) => r.phase === 'return') };
}

const hoursSince = (iso: string | null) => (iso ? (Date.now() - new Date(iso).getTime()) / 3_600_000 : Infinity);

/** Why a renter may (or may not) add photos for a phase right now. Returns null when allowed. */
export function renterUploadBlocker(b: Pick<BookingRow, 'status' | 'issued_at' | 'returned_at'>, phase: 'pickup' | 'return'): string | null {
  if (phase === 'pickup') {
    if (b.status === 'approved') return null;
    if (b.status === 'issued' && hoursSince(b.issued_at) <= RENTER_PHOTO_WINDOW_HOURS) return null;
    if (b.status === 'issued') return `Pickup photos can only be added within ${RENTER_PHOTO_WINDOW_HOURS} hours of collecting the item.`;
    return b.status === 'requested'
      ? 'Pickup photos can be added once the shop approves your booking.'
      : `Pickup photos are not accepted for a booking that is ${b.status}.`;
  }
  if (b.status === 'issued') return null;
  if (b.status === 'returned' && hoursSince(b.returned_at) <= RENTER_PHOTO_WINDOW_HOURS) return null;
  if (b.status === 'returned') return `Return photos can only be added within ${RENTER_PHOTO_WINDOW_HOURS} hours of returning the item.`;
  return ['requested', 'approved'].includes(b.status)
    ? 'Return photos can be added once you have collected the item.'
    : `Return photos are not accepted for a booking that is ${b.status}.`;
}

export function renterPhotoRoutes(deps: AppDeps) {
  const r = Router();
  const { db, storage, memory } = deps;

  async function loadBooking(id: string, shopId: string) {
    const b = await one<BookingRow>(db, 'select * from public.bookings where id = $1 and shop_id = $2', [id, shopId]);
    if (!b) throw notFound('Booking');
    return b;
  }

  r.get('/:id/renter-photos', async (req, res) => {
    const user = currentUser(req);
    const b = await loadBooking(uuid.parse(req.params.id), user.shopId);
    if (!isStaff(user) && b.customer_id !== user.id) throw forbidden();
    const photos = await renterPhotosFor(db, storage, b.id);
    const mine = b.customer_id === user.id;
    res.json({
      booking: { id: b.id, status: b.status },
      max_per_phase: MAX_RENTER_PHOTOS_PER_PHASE,
      can_upload: {
        pickup: mine && !renterUploadBlocker(b, 'pickup') && photos.pickup.length < MAX_RENTER_PHOTOS_PER_PHASE,
        return: mine && !renterUploadBlocker(b, 'return') && photos.return.length < MAX_RENTER_PHOTOS_PER_PHASE,
      },
      blockers: mine ? { pickup: renterUploadBlocker(b, 'pickup'), return: renterUploadBlocker(b, 'return') } : null,
      ...photos,
    });
  });

  r.post('/:id/renter-photos/:phase', imageUpload, async (req, res) => {
    const user = currentUser(req);
    const phase = phaseSchema.parse(req.params.phase);
    const b = await loadBooking(uuid.parse(req.params.id), user.shopId);
    // Only the renter of THIS booking can add renter evidence (staff use inspections instead).
    if (b.customer_id !== user.id) throw forbidden('Only the customer who rented this item can add renter photos.');
    const blocker = renterUploadBlocker(b, phase);
    if (blocker) throw conflict(blocker, { code: 'renter_photo_window' });
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const existing = await one<{ n: number }>(db, `select count(*)::int as n from public.equipment_images where booking_id = $1 and kind = 'renter' and phase = $2`, [b.id, phase]);
    if ((existing?.n ?? 0) + files.length > MAX_RENTER_PHOTOS_PER_PHASE) {
      throw badRequest(`You can add at most ${MAX_RENTER_PHOTOS_PER_PHASE} ${phase} photos per rental (${existing?.n ?? 0} already uploaded).`);
    }
    const saved = (await storeImages(db, storage, req, {
      shopId: user.shopId,
      equipmentId: b.equipment_id,
      kind: 'renter',
      bookingId: b.id,
      phase,
      uploadedBy: user.id,
      isDemo: b.is_demo,
    })) as unknown as Array<ImageRow & { id: string; created_at: string }>;

    const eq = await getEquipment(db, b.equipment_id, user.shopId, { includeDeleted: true });
    const total = (existing?.n ?? 0) + saved.length;
    const memId = await memory.record(db, {
      shopId: user.shopId,
      equipmentId: eq.id,
      eventType: 'renter_evidence',
      sourceTable: 'bookings',
      sourceId: b.id,
      idempotencyKey: `renter_evidence:bookings:${b.id}:${phase}:${saved[0].id}`,
      content: compose.renterEvidence(eq, b, phase, saved, total, saved[0].created_at),
      context: `renter ${phase} photos`,
      tags: ['renter_evidence', phase],
      occurredAt: saved[0].created_at,
      metadata: { booking_id: b.id, phase },
      isDemo: b.is_demo,
    });
    await notify(db, { shopId: user.shopId, type: 'renter_photos', title: `${eq.asset_code}: renter added ${saved.length} ${phase} photo(s)`, entityTable: 'bookings', entityId: b.id });
    await audit(db, { shopId: user.shopId, actorId: user.id, action: `renter_photos.${phase}`, entityTable: 'bookings', entityId: b.id, details: { count: saved.length } });
    const memoryResult = await memory.flush([memId]);
    res.status(201).json({ images: await withSignedUrls(storage, saved), total, memory: memoryResult });
  });

  return r;
}
