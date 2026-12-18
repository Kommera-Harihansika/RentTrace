import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { currentUser, isStaff, requireRole, type AuthUser } from '../lib/auth.js';
import { many, one, tx, type Queryable } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { errorMessage, logger } from '../lib/logger.js';
import { imageUpload, storeImages } from '../lib/upload.js';
import { audit, getEquipment, imagesFor, notify, withSignedUrls, type ImageRow } from '../domain/common.js';
import * as compose from '../memory/composer.js';
import type { ImageInput, KeyedText } from '../ai/provider.js';
import { renterPhotosFor } from './renter-photos.js';

const uuid = z.string().uuid();
const conditionEnum = z.enum(['excellent', 'good', 'fair', 'poor', 'damaged']);
const accessoryList = z.array(z.string().trim().min(1).max(60)).max(30);

export type InspectionRow = {
  id: string;
  shop_id: string;
  equipment_id: string;
  booking_id: string | null;
  type: 'intake' | 'pre_rental' | 'post_rental' | 'post_repair' | 'routine';
  status: 'draft' | 'submitted' | 'verified';
  condition: string | null;
  notes: string | null;
  accessories_present: string[];
  missing_accessories: string[];
  compared_to_inspection_id: string | null;
  ai_status: string;
  ai_result: Record<string, unknown> | null;
  memory_context: Record<string, unknown> | null;
  is_demo: boolean;
  created_at: string;
  submitted_at: string | null;
};

type DamageRow = {
  id: string;
  equipment_id: string;
  inspection_id: string;
  booking_id: string | null;
  location: string;
  description: string;
  severity: string;
  status: string;
  source: string;
  ai_confidence: number | null;
  matched_damage_id: string | null;
  created_at: string;
};

export async function loadInspection(q: Queryable, id: string, user: AuthUser, forUpdate = false) {
  const ins = await one<InspectionRow>(q, `select * from public.inspections where id = $1 and shop_id = $2 ${forUpdate ? 'for update' : ''}`, [id, user.shopId]);
  if (!ins) throw notFound('Inspection');
  if (!isStaff(user)) {
    const owns = ins.booking_id && (await one(q, 'select 1 from public.bookings where id = $1 and customer_id = $2', [ins.booking_id, user.id]));
    if (!owns) throw forbidden();
  }
  return ins;
}

/** Damage that is known to exist on the item right now (authoritative DB view), excluding a given inspection. */
export async function knownDamage(q: Queryable, equipmentId: string, excludeInspectionId?: string) {
  return many<DamageRow>(
    q,
    `select * from public.damage_records where equipment_id = $1 and status in ('pre_existing','verified_new')
       and ($2::uuid is null or inspection_id <> $2) order by created_at`,
    [equipmentId, excludeInspectionId ?? null],
  );
}

export function inspectionRoutes(deps: AppDeps) {
  const r = Router();
  const { db, memory, storage, ai } = deps;

  r.get('/', async (req, res) => {
    const user = currentUser(req);
    const q = z.object({ status: z.enum(['draft', 'submitted', 'verified']).optional(), equipment_id: uuid.optional() }).parse(req.query);
    const rows = await many(
      db,
      `select i.*, e.asset_code, e.name as equipment_name, b.customer_id,
         (select count(*)::int from public.damage_records d where d.inspection_id = i.id and d.status = 'suspected_new') as suspected_count,
         (select count(*)::int from public.equipment_images x where x.inspection_id = i.id) as photo_count
       from public.inspections i join public.equipment e on e.id = i.equipment_id left join public.bookings b on b.id = i.booking_id
       where i.shop_id = $1 and ($2::text is null or i.status::text = $2) and ($3::uuid is null or i.equipment_id = $3)
         and ($4::uuid is null or b.customer_id = $4)
       order by i.created_at desc limit 200`,
      [user.shopId, q.status ?? null, q.equipment_id ?? null, isStaff(user) ? null : user.id],
    );
    res.json({ inspections: rows });
  });

  /** Start an inspection. RECALL happens here: the item's memory is retrieved before staff inspect it. */
  r.post('/', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const input = z
      .object({ equipment_id: uuid, booking_id: uuid.nullish(), type: z.enum(['intake', 'pre_rental', 'post_rental', 'post_repair', 'routine']) })
      .parse(req.body);
    const eq = await getEquipment(db, input.equipment_id, user.shopId);
    if (input.type === 'pre_rental' || input.type === 'post_rental') {
      if (!input.booking_id) throw badRequest(`A ${input.type.replace('_', '-')} inspection must be linked to a booking.`);
      const b = await one<{ status: string; equipment_id: string }>(db, 'select status, equipment_id from public.bookings where id = $1 and shop_id = $2', [input.booking_id, user.shopId]);
      if (!b || b.equipment_id !== eq.id) throw badRequest('Booking does not belong to this item.');
      if (input.type === 'pre_rental' && b.status !== 'approved') throw conflict('Pre-rental inspections are for approved bookings.');
      if (input.type === 'post_rental' && b.status !== 'returned') throw conflict('Mark the booking as returned before the post-rental inspection.');
      const existing = await one<{ id: string }>(db, `select id from public.inspections where booking_id = $1 and type = $2 and status <> 'verified' order by created_at desc limit 1`, [input.booking_id, input.type]);
      if (existing) {
        res.json({ inspection: await one(db, 'select * from public.inspections where id = $1', [existing.id]), resumed: true });
        return;
      }
    }
    const previous = await one<{ id: string }>(
      db,
      `select id from public.inspections where equipment_id = $1 and status in ('submitted','verified') order by created_at desc limit 1`,
      [eq.id],
    );
    const recall = await memory.recall(eq, `Before inspecting ${eq.asset_code} (${eq.name}): what damage, missing accessories, repairs and verified outcomes are already known for this exact item?`);
    const ins = await tx(db, async (c) => {
      const row = await one<InspectionRow>(
        c,
        `insert into public.inspections (shop_id, equipment_id, booking_id, type, compared_to_inspection_id, memory_context, inspected_by, accessories_present, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
        [user.shopId, eq.id, input.booking_id ?? null, input.type, previous?.id ?? null, JSON.stringify(recall), user.id, eq.accessories, eq.is_demo],
      );
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'inspection.start', entityTable: 'inspections', entityId: row!.id, details: { type: input.type } });
      return row;
    });
    res.status(201).json({ inspection: ins, memory: recall });
  });

  r.get('/:id', async (req, res) => {
    const user = currentUser(req);
    const ins = await loadInspection(db, uuid.parse(req.params.id), user);
    const eq = await getEquipment(db, ins.equipment_id, user.shopId, { includeDeleted: true });
    const prev = ins.compared_to_inspection_id ? await one<InspectionRow>(db, 'select * from public.inspections where id = $1', [ins.compared_to_inspection_id]) : null;
    const [images, prevImages, damages, prevDamages, known, booking] = await Promise.all([
      imagesFor(db, { inspectionId: ins.id }),
      prev ? imagesFor(db, { inspectionId: prev.id }) : Promise.resolve([] as ImageRow[]),
      many<DamageRow>(db, 'select * from public.damage_records where inspection_id = $1 order by created_at', [ins.id]),
      prev ? many<DamageRow>(db, 'select * from public.damage_records where inspection_id = $1 order by created_at', [prev.id]) : Promise.resolve([]),
      knownDamage(db, ins.equipment_id, ins.id),
      ins.booking_id ? one(db, `select b.*, p.full_name as customer_name from public.bookings b join public.profiles p on p.id = b.customer_id where b.id = $1`, [ins.booking_id]) : Promise.resolve(null),
    ]);
    const renterPhotos = ins.booking_id ? await renterPhotosFor(db, storage, ins.booking_id) : { pickup: [], return: [] };
    res.json({
      renter_photos: renterPhotos,
      inspection: isStaff(user) ? ins : { ...ins, memory_context: null },
      equipment: { id: eq.id, asset_code: eq.asset_code, name: eq.name, accessories: eq.accessories, status: eq.status, condition: eq.condition },
      booking,
      images: await withSignedUrls(storage, images),
      damages,
      known_damage: known,
      previous: prev ? { inspection: prev, images: await withSignedUrls(storage, prevImages), damages: prevDamages } : null,
    });
  });

  r.post('/:id/images', requireRole('admin', 'staff'), imageUpload, async (req, res) => {
    const user = currentUser(req);
    const ins = await loadInspection(db, uuid.parse(req.params.id), user);
    if (ins.status === 'verified') throw conflict('This inspection is closed.');
    const saved = await storeImages(db, storage, req, { shopId: user.shopId, equipmentId: ins.equipment_id, kind: 'inspection', inspectionId: ins.id, uploadedBy: user.id, isDemo: ins.is_demo });
    res.status(201).json({ images: await withSignedUrls(storage, saved as { storage_path: string }[]) });
  });

  /** Submit staff observations. Possible new damage on return is recorded as UNVERIFIED (suspected_new). */
  r.post('/:id/submit', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const input = z
      .object({
        condition: conditionEnum,
        notes: z.string().trim().max(4000).nullish(),
        accessories_present: accessoryList.default([]),
        missing_accessories: accessoryList.default([]),
        damages: z
          .array(
            z.object({
              location: z.string().trim().min(2).max(200),
              description: z.string().trim().min(2).max(2000),
              severity: z.enum(['minor', 'moderate', 'major', 'critical']).default('minor'),
              matches_damage_id: uuid.nullish(),
            }),
          )
          .max(30)
          .default([]),
      })
      .parse(req.body);

    const result = await tx(db, async (c) => {
      const ins = await loadInspection(c, id, user, true);
      if (ins.status !== 'draft') throw conflict('This inspection was already submitted.');
      const photos = await one<{ n: number }>(c, 'select count(*)::int as n from public.equipment_images where inspection_id = $1', [id]);
      if ((photos?.n ?? 0) < 1) throw badRequest('Upload at least one photo as evidence before submitting.');
      const eq = await getEquipment(c, ins.equipment_id, user.shopId, { forUpdate: true });
      const booking = ins.booking_id ? await one<{ customer_id: string }>(c, 'select customer_id from public.bookings where id = $1', [ins.booking_id]) : null;
      const known = await knownDamage(c, eq.id, id);
      const knownIds = new Set(known.map((k) => k.id));

      const created: compose.DamageLite[] = [];
      const stillPresent: compose.DamageLite[] = [];
      for (const d of input.damages) {
        if (d.matches_damage_id) {
          if (!knownIds.has(d.matches_damage_id)) throw badRequest('matches_damage_id must reference known damage on this item.');
          stillPresent.push(known.find((k) => k.id === d.matches_damage_id)!);
          continue;
        }
        // On return, anything not already on record is only a POSSIBLE new damage until a human verifies it.
        const status = ins.type === 'post_rental' ? 'suspected_new' : 'pre_existing';
        const row = await one<DamageRow>(
          c,
          `insert into public.damage_records (shop_id, equipment_id, inspection_id, booking_id, location, description, severity, status, source, is_demo)
           values ($1,$2,$3,$4,$5,$6,$7,$8,'staff',$9) returning *`,
          [user.shopId, eq.id, id, ins.booking_id, d.location, d.description, d.severity, status, ins.is_demo],
        );
        created.push(row!);
      }
      const selfVerified = ins.type !== 'post_rental';
      const updated = await one<InspectionRow>(
        c,
        `update public.inspections set status = $2, condition = $3, notes = $4, accessories_present = $5, missing_accessories = $6,
           submitted_at = now(), verified_by = $7, verified_at = $8 where id = $1 returning *`,
        [id, selfVerified ? 'verified' : 'submitted', input.condition, input.notes ?? null, input.accessories_present, input.missing_accessories, selfVerified ? user.id : null, selfVerified ? new Date().toISOString() : null],
      );
      if (selfVerified) await c.query('update public.equipment set condition = $2 where id = $1', [eq.id, input.condition]);

      const allObserved = [...stillPresent.map((d) => ({ ...d, description: `${d.description} — still present, unchanged` })), ...created];
      const memId = await memory.record(c, {
        shopId: user.shopId,
        equipmentId: eq.id,
        eventType: ins.type === 'intake' ? 'condition_baseline' : 'inspection_recorded',
        sourceTable: 'inspections',
        sourceId: id,
        content: compose.inspectionRecorded(eq, updated!, allObserved, { customerId: booking?.customer_id, photoCount: photos!.n }),
        context: `${ins.type.replace('_', '-')} inspection`,
        tags: ['inspection', ins.type, ...(created.some((d) => d.status === 'suspected_new') ? ['possible_new_damage'] : [])],
        occurredAt: updated!.submitted_at!,
        metadata: { inspection_id: id, ...(ins.booking_id ? { booking_id: ins.booking_id } : {}) },
        isDemo: ins.is_demo,
      });
      const suspected = created.filter((d) => d.status === 'suspected_new');
      if (suspected.length) {
        await notify(c, { shopId: user.shopId, type: 'damage_alert', title: `${eq.asset_code}: ${suspected.length} possible new damage finding(s)`, body: 'Awaiting staff verification', entityTable: 'inspections', entityId: id });
      }
      await notify(c, { shopId: user.shopId, type: 'inspection_completed', title: `${eq.asset_code} ${ins.type.replace('_', '-')} inspection submitted`, entityTable: 'inspections', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'inspection.submit', entityTable: 'inspections', entityId: id, details: { damages: input.damages.length } });
      return { inspection: updated, damages: created, memId };
    });
    const memoryResult = await memory.flush([result.memId]);
    res.json({ inspection: result.inspection, damages: result.damages, memory: memoryResult });
  });

  /**
   * AI comparison: previous recorded condition + Hindsight memory + current photos.
   * Output is advisory: possible new damage becomes an UNVERIFIED suggestion that staff must verify.
   */
  r.post('/:id/analyze', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const ins = await loadInspection(db, id, user);
    if (ins.status === 'verified') throw conflict('This inspection is closed.');
    const eq = await getEquipment(db, ins.equipment_id, user.shopId, { includeDeleted: true });
    const prev = ins.compared_to_inspection_id ? await one<InspectionRow>(db, 'select * from public.inspections where id = $1', [ins.compared_to_inspection_id]) : null;
    const known = await knownDamage(db, eq.id, id);
    const staffObs = await many<DamageRow>(db, `select * from public.damage_records where inspection_id = $1 and source = 'staff'`, [id]);

    // RECALL: the item's own history from Hindsight (not chat history, not a DB copy).
    const recall = await memory.recall(eq, `Condition history of ${eq.asset_code}: previously recorded damage (location, verified or not), repairs, and disputes.`);
    const memoryKeys: Record<string, string | null> = {};
    const memories: KeyedText[] = recall.memories.slice(0, 12).map((m, i) => {
      memoryKeys[`M${i + 1}`] = m.ref?.memoryEventId ?? null;
      return { key: `M${i + 1}`, text: m.text, date: m.occurredAt };
    });
    const damageKeys: Record<string, string> = {};
    const knownKeyed: KeyedText[] = known.map((d, i) => {
      damageKeys[`D${i + 1}`] = d.id;
      return { key: `D${i + 1}`, text: compose.describeDamage(d), date: d.created_at };
    });

    const baseContext = { recall, damage_keys: damageKeys, memory_keys: memoryKeys };
    if (!ai) {
      await db.query(`update public.inspections set ai_status = 'unavailable', ai_error = $2 where id = $1`, [id, 'AI analysis is not configured (GROQ_API_KEY missing).']);
      res.json({ status: 'unavailable', message: 'AI image analysis is not configured. Compare the previous and current photos manually; the the recalled history of this item is shown alongside.', ...baseContext });
      return;
    }

    try {
      const [prevImgs, curImgs] = await Promise.all([prev ? imagesFor(db, { inspectionId: prev.id }) : Promise.resolve([] as ImageRow[]), imagesFor(db, { inspectionId: id })]);
      const pick = [...prevImgs.slice(0, 1).map((i) => ({ i, label: `PREVIOUS (${prev!.type.replace('_', '-')} inspection ${String(prev!.created_at).slice(0, 10)})${i.caption ? ` — ${i.caption}` : ''}` })),
        ...curImgs.map((i) => ({ i, label: `CURRENT (return inspection)${i.caption ? ` — ${i.caption}` : ''}` }))];
      const images: ImageInput[] = [];
      for (const p of pick) {
        const data = await storage.download(p.i.storage_path);
        if (data) images.push({ label: p.label, mime: p.i.mime_type, data });
      }
      const result = await ai.compareCondition({
        asset: eq.asset_code,
        name: eq.name,
        previous: { inspectionLabel: prev ? `${prev.type} on ${String(prev.created_at).slice(0, 10)}` : null, condition: prev?.condition ?? null, notes: prev?.notes ?? null },
        knownDamage: knownKeyed,
        current: { condition: ins.condition, notes: ins.notes, staffObservations: staffObs.map((d) => `${d.location}: ${d.description}`), missingAccessories: ins.missing_accessories },
        memories,
        images,
      });

      const saved = await tx(db, async (c) => {
        // Re-running analysis replaces earlier unverified AI suggestions for this inspection.
        await c.query(`delete from public.damage_records where inspection_id = $1 and source = 'ai_suggestion' and status = 'suspected_new'`, [id]);
        const suggestions = [];
        for (const f of result.findings) {
          if (f.classification !== 'possible_new') continue;
          const row = await one(
            c,
            `insert into public.damage_records (shop_id, equipment_id, inspection_id, booking_id, location, description, severity, status, source, ai_confidence, is_demo)
             values ($1,$2,$3,$4,$5,$6,$7,'suspected_new','ai_suggestion',$8,$9) returning *`,
            [user.shopId, eq.id, id, ins.booking_id, f.location, f.description, f.severity, Math.round(f.confidence * 100) / 100, ins.is_demo],
          );
          suggestions.push(row);
        }
        const stored = { ...result, model: images.length ? ai.visionModel : ai.textModel, images_analyzed: images.length, damage_keys: damageKeys, memory_keys: memoryKeys, analyzed_at: new Date().toISOString() };
        await c.query(`update public.inspections set ai_status = 'completed', ai_model = $2, ai_result = $3, ai_error = null where id = $1`, [id, stored.model, JSON.stringify({ ...stored, recalled_memories: memories })]);
        if (suggestions.length) {
          await notify(c, { shopId: user.shopId, type: 'damage_alert', title: `${eq.asset_code}: AI flagged ${suggestions.length} possible new damage`, body: 'Unverified — staff must review before any charge.', entityTable: 'inspections', entityId: id });
        }
        await audit(c, { shopId: user.shopId, actorId: user.id, action: 'inspection.ai_analyze', entityTable: 'inspections', entityId: id, details: { findings: result.findings.length, suggestions: suggestions.length } });
        return { stored, suggestions };
      });
      res.json({ status: 'completed', result: saved.stored, suggestions: saved.suggestions, ...baseContext });
    } catch (err) {
      logger.warn('AI analysis failed', { inspectionId: id, error: errorMessage(err) });
      await db.query(`update public.inspections set ai_status = 'failed', ai_error = $2 where id = $1`, [id, errorMessage(err).slice(0, 1000)]);
      res.json({ status: 'failed', message: 'AI analysis could not be completed. Your inspection data is safe — continue with a manual comparison.', error: errorMessage(err), ...baseContext });
    }
  });

  /** Close a post-rental inspection once every possible new damage has a human decision. */
  r.post('/:id/complete', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const { next_status } = z.object({ next_status: z.enum(['available', 'under_repair', 'maintenance']).default('available') }).parse(req.body ?? {});
    const out = await tx(db, async (c) => {
      const ins = await loadInspection(c, id, user, true);
      if (ins.status !== 'submitted') throw conflict(ins.status === 'draft' ? 'Submit the inspection first.' : 'Inspection already completed.');
      const pending = await one<{ n: number }>(c, `select count(*)::int as n from public.damage_records where inspection_id = $1 and status = 'suspected_new'`, [id]);
      if ((pending?.n ?? 0) > 0) throw conflict(`${pending!.n} possible damage finding(s) still need a staff decision.`, { code: 'verification_required' });
      const updated = await one(c, `update public.inspections set status = 'verified', verified_by = $2, verified_at = now() where id = $1 returning *`, [id, user.id]);
      const eq = await getEquipment(c, ins.equipment_id, user.shopId, { forUpdate: true });
      await c.query('update public.equipment set status = $2, condition = coalesce($3, condition) where id = $1', [eq.id, next_status, ins.condition]);
      if (ins.booking_id) {
        const b = await one<{ customer_id: string }>(c, `update public.bookings set status = 'completed' where id = $1 and status = 'returned' returning customer_id`, [ins.booking_id]);
        if (b) await notify(c, { shopId: user.shopId, recipientId: b.customer_id, type: 'inspection_completed', title: `Return inspection for ${eq.name} is complete`, body: 'You can view the inspection report in your dashboard.', entityTable: 'inspections', entityId: id });
      }
      await notify(c, { shopId: user.shopId, type: 'inspection_completed', title: `${eq.asset_code} inspection verified — now ${next_status.replace('_', ' ')}`, entityTable: 'inspections', entityId: id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'inspection.complete', entityTable: 'inspections', entityId: id, details: { next_status } });
      return updated;
    });
    res.json({ inspection: out });
  });

  return r;
}
