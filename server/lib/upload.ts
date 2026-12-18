import multer from 'multer';
import type { Request } from 'express';
import type { Queryable } from './db.js';
import { one } from './db.js';
import { badRequest } from './errors.js';
import { evidencePath, sniffImage, type EvidenceStorage } from './storage.js';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 6, fields: 10 },
}).array('images', 6);

/** Validates file bytes (not the client-declared type), stores privately and records metadata. */
export async function storeImages(
  q: Queryable,
  storage: EvidenceStorage,
  req: Request,
  target: { shopId: string; equipmentId: string; kind: 'catalog' | 'inspection' | 'repair' | 'dispute' | 'renter'; inspectionId?: string; repairId?: string; disputeId?: string; bookingId?: string; phase?: 'pickup' | 'return'; uploadedBy: string; isDemo?: boolean },
) {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) throw badRequest('Attach at least one image in the "images" field.');
  const captions = typeof req.body?.caption === 'string' ? [req.body.caption] : Array.isArray(req.body?.caption) ? req.body.caption : [];
  const sniffed = files.map((f) => ({ f, type: sniffImage(f.buffer) }));
  const bad = sniffed.find((s) => !s.type);
  if (bad) throw badRequest(`"${bad.f.originalname}" is not a JPEG, PNG or WebP image.`);
  const saved = [];
  for (const [i, { f, type }] of sniffed.entries()) {
    const path = evidencePath({
      shopId: target.shopId,
      equipmentId: target.equipmentId,
      scope: target.kind,
      scopeId: target.inspectionId ?? target.repairId ?? target.disputeId ?? (target.bookingId && target.phase ? `${target.bookingId}-${target.phase}` : undefined),
      ext: type!.ext,
    });
    await storage.upload(path, f.buffer, type!.mime);
    const caption = typeof captions[i] === 'string' ? captions[i].slice(0, 300) : null;
    const row = await one(
      q,
      `insert into public.equipment_images (shop_id, equipment_id, inspection_id, repair_id, dispute_id, booking_id, phase, kind, storage_path, mime_type, size_bytes, caption, uploaded_by, is_demo)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning *`,
      [target.shopId, target.equipmentId, target.inspectionId ?? null, target.repairId ?? null, target.disputeId ?? null, target.bookingId ?? null, target.phase ?? null, target.kind, path, type!.mime, f.size, caption, target.uploadedBy, target.isDemo ?? false],
    );
    saved.push(row);
  }
  return saved;
}
