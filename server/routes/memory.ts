import { Router, type Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { currentUser, requireRole } from '../lib/auth.js';
import { many, one, type Queryable } from '../lib/db.js';
import { forbidden, notFound, unauthorized } from '../lib/errors.js';
import { errorMessage, logger } from '../lib/logger.js';
import { getEquipment } from '../domain/common.js';
import { describeDamage, shortId } from '../memory/composer.js';
import type { KeyedText } from '../ai/provider.js';
import type { RecallOutcome } from '../memory/service.js';

const uuid = z.string().uuid();

interface Fact extends KeyedText {
  ref: { table: string; id: string } | null;
}

/** Authoritative database facts about one item, keyed F1..Fn so AI answers can cite them. */
export async function equipmentFacts(q: Queryable, equipmentId: string): Promise<Fact[]> {
  const [repairs, damage, rentals, lastInspection, disputes] = await Promise.all([
    many<{ id: string; fault: string; outcome: string | null; status: string; completed_at: string | null; started_at: string }>(
      q, `select id, fault, outcome, status, completed_at, started_at from public.repair_records where equipment_id = $1 order by started_at`, [equipmentId]),
    many<{ id: string; location: string; description: string; severity: string; status: string; source: string; ai_confidence: number | null; created_at: string }>(
      q, `select * from public.damage_records where equipment_id = $1 and status in ('pre_existing','verified_new','suspected_new') order by created_at`, [equipmentId]),
    one<{ n: number; last_return: string | null }>(q, `select count(*)::int as n, max(returned_at) as last_return from public.bookings where equipment_id = $1 and status in ('returned','completed')`, [equipmentId]),
    one<{ id: string; type: string; condition: string | null; created_at: string; missing_accessories: string[] }>(
      q, `select id, type, condition, created_at, missing_accessories from public.inspections where equipment_id = $1 and status in ('submitted','verified') order by created_at desc limit 1`, [equipmentId]),
    many<{ id: string; status: string; reason: string }>(q, `select id, status, reason from public.disputes where equipment_id = $1 order by created_at`, [equipmentId]),
  ]);
  const facts: Fact[] = [];
  const add = (text: string, ref: Fact['ref'], date?: string | null) => facts.push({ key: `F${facts.length + 1}`, text, ref, date: date ?? null });
  const completed = repairs.filter((r) => r.status === 'completed');
  add(`Database: ${completed.length} completed repair(s)${repairs.length > completed.length ? ` and ${repairs.length - completed.length} open/cancelled` : ''} on record for this item.`, null);
  for (const r of completed) add(`Repair ${shortId(r.id)} completed ${String(r.completed_at).slice(0, 10)}: ${r.fault} — outcome ${r.outcome?.replace('_', ' ')}.`, { table: 'repair_records', id: r.id }, r.completed_at);
  if (!damage.length) add('Database: no open damage is currently on record for this item.', null);
  for (const d of damage) add(`Current damage on record — ${describeDamage(d)}.`, { table: 'damage_records', id: d.id }, d.created_at);
  add(`Database: ${rentals?.n ?? 0} completed rental(s); last return ${rentals?.last_return ? String(new Date(rentals.last_return).toISOString()).slice(0, 10) : 'never'}.`, null);
  if (lastInspection)
    add(`Most recent inspection ${shortId(lastInspection.id)} (${lastInspection.type}) on ${new Date(lastInspection.created_at).toISOString().slice(0, 10)} graded ${lastInspection.condition ?? 'n/a'}${lastInspection.missing_accessories.length ? `, missing: ${lastInspection.missing_accessories.join(', ')}` : ''}.`, { table: 'inspections', id: lastInspection.id }, lastInspection.created_at);
  for (const d of disputes) add(`Dispute ${shortId(d.id)}: ${d.reason} — status ${d.status.replace(/_/g, ' ')}.`, { table: 'disputes', id: d.id });
  return facts;
}

const memKeyed = (recall: RecallOutcome, max = 15): Array<KeyedText & { ref: RecallOutcome['memories'][number]['ref']; memoryId: string }> =>
  recall.memories.slice(0, max).map((m, i) => ({ key: `M${i + 1}`, text: m.text, date: m.occurredAt, ref: m.ref, memoryId: m.id }));

const reflectionSchema = {
  type: 'object',
  properties: {
    risk_level: { type: 'string', enum: ['low', 'medium', 'high'] },
    recurring_patterns: { type: 'array', items: { type: 'string' } },
    repair_effectiveness: { type: 'array', items: { type: 'string' } },
    pre_rental_checks: { type: 'array', items: { type: 'string' } },
    verified_vs_unverified: { type: 'string' },
  },
  required: ['risk_level', 'recurring_patterns', 'repair_effectiveness', 'pre_rental_checks'],
};

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function memoryRoutes(deps: AppDeps) {
  const { db, memory, ai, config } = deps;

  /** Routes mounted under /api/equipment/:id/memory */
  const item = Router({ mergeParams: true });
  item.use(requireRole('admin', 'staff'));

  item.get('/timeline', async (req: Request<{ id: string }>, res) => {
    const user = currentUser(req);
    const eq = await getEquipment(db, uuid.parse(req.params.id), user.shopId, { includeDeleted: true });
    const events = await many(
      db,
      `select id, event_type, source_table, source_id, content, context, tags, occurred_at, status, attempts, last_error, retained_at, hindsight_bank_id, is_demo
       from public.memory_events where equipment_id = $1 order by occurred_at desc`,
      [eq.id],
    );
    const [bankSize, health] = await Promise.all([memory.bankSize(eq), memory.health()]);
    res.json({ equipment: { id: eq.id, asset_code: eq.asset_code, name: eq.name, memory_bank_id: eq.memory_bank_id }, events, bank: { id: eq.memory_bank_id, memories: bankSize, hindsight: health } });
  });

  item.post('/recall', async (req: Request<{ id: string }>, res) => {
    const user = currentUser(req);
    const { query } = z.object({ query: z.string().trim().min(3).max(500) }).parse(req.body);
    const eq = await getEquipment(db, uuid.parse(req.params.id), user.shopId, { includeDeleted: true });
    res.json(await memory.recall(eq, query));
  });

  /** REFLECT: Hindsight synthesises recurring patterns and repair effectiveness for this item. */
  item.post('/reflect', async (req: Request<{ id: string }>, res) => {
    const user = currentUser(req);
    const eq = await getEquipment(db, uuid.parse(req.params.id), user.shopId, { includeDeleted: true });
    const { question } = z.object({ question: z.string().trim().max(500).optional() }).parse(req.body ?? {});
    const out = await memory.reflect(
      eq,
      question ??
        `Review the full history of ${eq.asset_code}. Which faults or damage recur? Did past repairs hold up or did the same fault come back? ` +
          `What should staff check before the next rental? Separate verified facts from unverified AI suggestions.`,
      { responseSchema: reflectionSchema, context: `Rental item ${eq.asset_code} (${eq.name})` },
    );
    res.json(out);
  });

  /** "Ask Equipment Memory": answers grounded in recalled memories + DB facts, with traceable references. */
  item.post('/ask', async (req: Request<{ id: string }>, res) => {
    const user = currentUser(req);
    const { question } = z.object({ question: z.string().trim().min(3).max(500) }).parse(req.body);
    const eq = await getEquipment(db, uuid.parse(req.params.id), user.shopId, { includeDeleted: true });
    const [recall, facts] = await Promise.all([memory.recall(eq, question), equipmentFacts(db, eq.id)]);
    const mems = memKeyed(recall);
    const sources = [
      ...mems.map((m) => ({ key: m.key, kind: 'memory' as const, text: m.text, date: m.date, ref: m.ref ? { table: m.ref.sourceTable, id: m.ref.sourceId, memory_event_id: m.ref.memoryEventId, event_type: m.ref.eventType } : null })),
      ...facts.map((f) => ({ key: f.key, kind: 'database' as const, text: f.text, date: f.date, ref: f.ref ? { ...f.ref, memory_event_id: null, event_type: null } : null })),
    ];
    let answer: string | null = null;
    let citations: string[] = [];
    let confidence: string | null = null;
    let mode: 'groq_grounded' | 'hindsight_reflect' | 'unavailable' = 'unavailable';
    let error: string | undefined;
    if (ai) {
      try {
        const out = await ai.answerQuestion({ asset: eq.asset_code, name: eq.name, question, memories: mems, facts });
        const valid = new Set(sources.map((s) => s.key));
        answer = out.answer;
        citations = out.citations.filter((c) => valid.has(c));
        confidence = out.confidence;
        mode = 'groq_grounded';
      } catch (err) {
        error = errorMessage(err);
        logger.warn('Groq answer failed, falling back to Hindsight reflect', { error });
      }
    }
    if (!answer) {
      const reflected = await memory.reflect(eq, question, { context: `Question from shop staff about ${eq.asset_code}. Cite record ids where possible.` });
      if (reflected.status === 'ok' && reflected.text) {
        answer = reflected.text;
        mode = 'hindsight_reflect';
        reflected.references.forEach((r, i) => {
          const key = `R${i + 1}`;
          sources.push({ key, kind: 'memory', text: r.text, date: r.ref?.occurredAt ?? null, ref: r.ref ? { table: r.ref.sourceTable, id: r.ref.sourceId, memory_event_id: r.ref.memoryEventId, event_type: r.ref.eventType } : null });
          citations.push(key);
        });
      } else {
        error = [error, reflected.error].filter(Boolean).join(' | ') || undefined;
      }
    }
    res.json({
      question,
      answer,
      mode,
      confidence,
      citations,
      sources,
      memory_status: recall.status,
      error,
      note:
        mode === 'unavailable'
          ? 'No AI reasoning service is reachable right now. The recalled memories and database facts below are still accurate.'
          : 'Answer generated only from the cited memories and database records.',
    });
  });

  /** Routes mounted under /api/memory */
  const root = Router();

  root.get('/status', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const counts = await many<{ status: string; n: number }>(db, `select status, count(*)::int as n from public.memory_events where shop_id = $1 group by status`, [user.shopId]);
    const failures = await many(db, `select m.id, m.event_type, m.attempts, m.last_error, m.updated_at, e.asset_code from public.memory_events m join public.equipment e on e.id = m.equipment_id where m.shop_id = $1 and m.status = 'failed' order by m.updated_at desc limit 20`, [user.shopId]);
    res.json({ counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), failures, hindsight: await memory.health(), ai: ai ? { configured: true, text_model: ai.textModel, vision_model: ai.visionModel } : { configured: false } });
  });

  /** Outbox retry. Called by Vercel Cron (Bearer CRON_SECRET) or manually by an admin. */
  root.post('/sync', async (req, res, next) => {
    const header = req.headers.authorization ?? '';
    const cronOk = !!config.CRON_SECRET && header.startsWith('Bearer ') && safeEqual(header.slice(7), config.CRON_SECRET);
    if (!cronOk) {
      if (!req.user) return next(unauthorized());
      if (req.user.role !== 'admin') return next(forbidden());
    }
    const result = await memory.syncPending(100, cronOk ? undefined : req.user!.shopId);
    res.json(result);
  });
  // Vercel Cron issues GET requests.
  root.get('/sync', async (req, res, next) => {
    const header = req.headers.authorization ?? '';
    if (!config.CRON_SECRET || !header.startsWith('Bearer ') || !safeEqual(header.slice(7), config.CRON_SECRET)) return next(unauthorized());
    res.json(await memory.syncPending(100));
  });

  root.post('/events/:eventId/retry', requireRole('admin'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.eventId);
    const ev = await one(db, 'select id from public.memory_events where id = $1 and shop_id = $2', [id, user.shopId]);
    if (!ev) throw notFound('Memory event');
    await db.query(`update public.memory_events set attempts = 0 where id = $1 and status <> 'retained'`, [id]);
    const ok = await memory.processOne(id);
    res.json({ retained: ok, event: await one(db, 'select id, status, attempts, last_error, retained_at from public.memory_events where id = $1', [id]) });
  });

  return { item, root };
}

/** Smart pre-rental alerts for a booking: recall + reflect + DB facts, applied to the next rental. */
export function preRentalBriefRoute(deps: AppDeps) {
  const { db, memory, ai } = deps;
  const r = Router();
  r.get('/:id/pre-rental-brief', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const b = await one<{ equipment_id: string }>(db, 'select equipment_id from public.bookings where id = $1 and shop_id = $2', [uuid.parse(req.params.id), user.shopId]);
    if (!b) throw notFound('Booking');
    const eq = await getEquipment(db, b.equipment_id, user.shopId, { includeDeleted: true });
    const [recall, reflection, facts] = await Promise.all([
      memory.recall(eq, `Before renting ${eq.asset_code} again: existing damage, verified new damage, repeat faults, repair outcomes, missing accessories and disputes.`),
      memory.reflect(eq, `A customer is about to rent ${eq.asset_code}. Based on its history, what should staff inspect and photograph before handing it over, and what recurring problems exist?`, {
        responseSchema: reflectionSchema,
      }),
      equipmentFacts(db, eq.id),
    ]);
    const mems = memKeyed(recall);
    let briefing = null;
    let mode: 'groq' | 'reflection_only' | 'database_only' = 'database_only';
    let error: string | undefined;
    if (ai) {
      try {
        briefing = await ai.preRentalAlerts({ asset: eq.asset_code, name: eq.name, memories: mems, facts, reflection: reflection.text });
        mode = 'groq';
      } catch (err) {
        error = errorMessage(err);
      }
    }
    if (!briefing && reflection.status === 'ok' && reflection.structured) mode = 'reflection_only';
    res.json({
      equipment: { id: eq.id, asset_code: eq.asset_code, name: eq.name },
      mode,
      briefing,
      reflection,
      memory: { status: recall.status, error: recall.error, memories: mems.map((m) => ({ key: m.key, text: m.text, date: m.date, ref: m.ref })) },
      facts,
      error,
    });
  });
  return r;
}
