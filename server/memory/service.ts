import type { Db, Queryable } from '../lib/db.js';
import { many, one } from '../lib/db.js';
import { logger, errorMessage } from '../lib/logger.js';
import type { MemoryStore, RecalledMemory } from './store.js';

export type MemoryEventType =
  | 'equipment_registered'
  | 'condition_baseline'
  | 'rental_issued'
  | 'rental_returned'
  | 'inspection_recorded'
  | 'damage_verified'
  | 'damage_rejected'
  | 'repair_completed'
  | 'maintenance_completed'
  | 'dispute_resolved';

export type SourceTable =
  | 'equipment'
  | 'inspections'
  | 'bookings'
  | 'damage_records'
  | 'repair_records'
  | 'maintenance_records'
  | 'disputes';

export interface NewMemoryEvent {
  shopId: string;
  equipmentId: string;
  eventType: MemoryEventType;
  sourceTable: SourceTable;
  sourceId: string;
  content: string;
  context: string;
  tags?: string[];
  metadata?: Record<string, string>;
  occurredAt: string | Date;
  isDemo?: boolean;
  /** Defaults to `${eventType}:${sourceTable}:${sourceId}` so a replayed domain event cannot create a second memory. */
  idempotencyKey?: string;
}

export interface EquipmentRef {
  id: string;
  shop_id: string;
  asset_code: string;
  name: string;
  memory_bank_id: string | null;
}

export interface MemoryReference {
  memoryEventId: string;
  eventType: string;
  sourceTable: string;
  sourceId: string;
  occurredAt: string;
}

export interface RecalledWithRef extends RecalledMemory {
  ref: MemoryReference | null;
}

export type MemoryOutcomeStatus = 'ok' | 'unavailable' | 'disabled';

export interface RecallOutcome {
  status: MemoryOutcomeStatus;
  bankId: string;
  query: string;
  memories: RecalledWithRef[];
  error?: string;
}

export interface ReflectOutcome {
  status: MemoryOutcomeStatus;
  bankId: string;
  text: string | null;
  structured: Record<string, unknown> | null;
  references: Array<{ text: string; ref: MemoryReference | null }>;
  error?: string;
}

type MemoryEventRow = {
  id: string;
  shop_id: string;
  equipment_id: string;
  event_type: string;
  source_table: string;
  source_id: string;
  content: string;
  context: string;
  tags: string[];
  metadata: Record<string, string>;
  occurred_at: Date;
  status: 'pending' | 'retained' | 'failed';
  attempts: number;
};

const MAX_ATTEMPTS = 12;

export function bankMissions(asset: string, name: string) {
  return {
    reflectMission:
      `You are the long-term memory of ONE physical rental item: ${asset} (${name}). ` +
      `Reason only about this item's own history. Always separate VERIFIED facts (confirmed by shop staff or an admin) ` +
      `from UNVERIFIED AI suggestions. Identify recurring faults, whether past repairs held up, and concrete things ` +
      `staff should inspect before the next rental. Never conclude that a customer caused damage unless a human verified it.`,
    retainMission:
      `Extract durable facts about the physical condition of rental item ${asset}: damage (location, severity, ` +
      `verification status), missing accessories, repairs (fault, work performed, outcome), maintenance, rental ` +
      `issue/return events and dispute outcomes. Preserve record ids, dates and whether a fact was verified by a human.`,
  };
}

export class MemoryService {
  constructor(
    private db: Db,
    private store: MemoryStore | null,
    private opts: { bankPrefix: string; flushTimeoutMs: number },
  ) {}

  get enabled() {
    return this.store !== null;
  }

  bankIdFor(equipmentId: string) {
    // Stable identity: derived from the immutable equipment UUID, never from a renameable code.
    return `${this.opts.bankPrefix}-eq-${equipmentId}`;
  }

  /**
   * Writes the memory to the outbox inside the caller's DB transaction.
   * The rental transaction and the memory record commit (or roll back) together;
   * delivery to Hindsight happens afterwards and never blocks or loses the transaction.
   */
  async record(q: Queryable, ev: NewMemoryEvent): Promise<string> {
    const key = ev.idempotencyKey ?? `${ev.eventType}:${ev.sourceTable}:${ev.sourceId}`;
    const inserted = await one<{ id: string }>(
      q,
      `insert into public.memory_events
         (shop_id, equipment_id, event_type, source_table, source_id, idempotency_key, content, context, tags, metadata, occurred_at, is_demo)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       on conflict (idempotency_key) do nothing
       returning id`,
      [
        ev.shopId,
        ev.equipmentId,
        ev.eventType,
        ev.sourceTable,
        ev.sourceId,
        key,
        ev.content,
        ev.context,
        ev.tags ?? [],
        JSON.stringify(ev.metadata ?? {}),
        ev.occurredAt instanceof Date ? ev.occurredAt.toISOString() : ev.occurredAt,
        ev.isDemo ?? false,
      ],
    );
    if (inserted) return inserted.id;
    const existing = await one<{ id: string }>(q, 'select id from public.memory_events where idempotency_key = $1', [key]);
    return existing!.id;
  }

  /** Deliver specific outbox rows to Hindsight, bounded by a timeout so API responses stay fast. */
  async flush(ids: string[]): Promise<{ retained: number; failed: number; skipped: boolean }> {
    if (!this.store || ids.length === 0) return { retained: 0, failed: 0, skipped: true };
    let retained = 0;
    let failed = 0;
    const work = (async () => {
      for (const id of ids) {
        const ok = await this.processOne(id);
        if (ok) retained++;
        else failed++;
      }
    })();
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), this.opts.flushTimeoutMs).unref?.());
    const res = await Promise.race([work.then(() => 'done' as const), timeout]);
    if (res === 'timeout') logger.warn('Memory flush timed out; pending events will be retried by sync', { ids });
    return { retained, failed, skipped: false };
  }

  /** Retain one outbox row. Row-level locking prevents two workers from delivering the same event concurrently. */
  async processOne(id: string): Promise<boolean> {
    if (!this.store) return false;
    const client = await this.db.connect();
    try {
      await client.query('begin');
      const ev = await one<MemoryEventRow>(
        client,
        `select * from public.memory_events where id = $1 and status <> 'retained' for update skip locked`,
        [id],
      );
      if (!ev) {
        await client.query('commit');
        return true; // already retained or being processed elsewhere
      }
      const eq = await one<EquipmentRef>(
        client,
        'select id, shop_id, asset_code, name, memory_bank_id from public.equipment where id = $1',
        [ev.equipment_id],
      );
      if (!eq) throw new Error('Equipment for memory event no longer exists');
      try {
        const bankId = await this.ensureBank(client, eq);
        await this.store.retain(bankId, {
          content: ev.content,
          documentId: ev.id,
          timestamp: new Date(ev.occurred_at).toISOString(),
          context: ev.context,
          tags: Array.from(new Set([`equipment:${eq.asset_code}`, `event:${ev.event_type}`, ...ev.tags])),
          metadata: {
            ...ev.metadata,
            memory_event_id: ev.id,
            equipment_id: eq.id,
            asset_code: eq.asset_code,
            event_type: ev.event_type,
            source_table: ev.source_table,
            source_id: ev.source_id,
          },
        });
        await client.query(
          `update public.memory_events
              set status = 'retained', attempts = attempts + 1, last_error = null, hindsight_bank_id = $2, retained_at = now()
            where id = $1`,
          [ev.id, bankId],
        );
        await client.query('commit');
        return true;
      } catch (err) {
        await client.query(
          `update public.memory_events set status = 'failed', attempts = attempts + 1, last_error = $2 where id = $1`,
          [ev.id, errorMessage(err).slice(0, 1000)],
        );
        await client.query('commit');
        logger.warn('Memory retain failed; will retry', { memoryEventId: ev.id, error: errorMessage(err) });
        return false;
      }
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      logger.error('Memory processing error', { memoryEventId: id, error: errorMessage(err) });
      return false;
    } finally {
      client.release();
    }
  }

  private async ensureBank(q: Queryable, eq: EquipmentRef): Promise<string> {
    const bankId = eq.memory_bank_id ?? this.bankIdFor(eq.id);
    await this.store!.ensureBank(bankId, bankMissions(eq.asset_code, eq.name));
    if (!eq.memory_bank_id) {
      await q.query('update public.equipment set memory_bank_id = $2 where id = $1 and memory_bank_id is null', [eq.id, bankId]);
    }
    return bankId;
  }

  /** Retry pending / failed outbox rows (called by the cron endpoint and the CLI). */
  async syncPending(limit = 50, shopId?: string): Promise<{ attempted: number; retained: number; failed: number }> {
    if (!this.store) return { attempted: 0, retained: 0, failed: 0 };
    const rows = await many<{ id: string }>(
      this.db,
      `select id from public.memory_events
        where status <> 'retained' and attempts < $1 and ($3::uuid is null or shop_id = $3)
        order by occurred_at asc limit $2`,
      [MAX_ATTEMPTS, limit, shopId ?? null],
    );
    let retained = 0;
    let failed = 0;
    for (const r of rows) {
      if (await this.processOne(r.id)) retained++;
      else failed++;
    }
    return { attempted: rows.length, retained, failed };
  }

  /** Map Hindsight document ids (= memory_events.id) back to authoritative database records. */
  async resolveReferences(documentIds: Array<string | null | undefined>): Promise<Map<string, MemoryReference>> {
    const ids = Array.from(new Set(documentIds.filter((d): d is string => !!d && /^[0-9a-f-]{36}$/i.test(d))));
    const map = new Map<string, MemoryReference>();
    if (!ids.length) return map;
    const rows = await many<{ id: string; event_type: string; source_table: string; source_id: string; occurred_at: Date }>(
      this.db,
      'select id, event_type, source_table, source_id, occurred_at from public.memory_events where id = any($1::uuid[])',
      [ids],
    );
    for (const r of rows) {
      map.set(r.id, {
        memoryEventId: r.id,
        eventType: r.event_type,
        sourceTable: r.source_table,
        sourceId: r.source_id,
        occurredAt: new Date(r.occurred_at).toISOString(),
      });
    }
    return map;
  }

  async recall(eq: EquipmentRef, query: string): Promise<RecallOutcome> {
    const bankId = eq.memory_bank_id ?? this.bankIdFor(eq.id);
    if (!this.store) return { status: 'disabled', bankId, query, memories: [], error: 'Hindsight is not configured' };
    // Even if no bank exists yet we still ask Hindsight: an outage must be reported, not hidden as "no memories".
    try {
      const results = await this.store.recall(bankId, query);
      const refs = await this.resolveReferences(results.map((r) => r.documentId ?? r.metadata.memory_event_id));
      return {
        status: 'ok',
        bankId,
        query,
        memories: results.map((m) => ({ ...m, ref: refs.get(m.documentId ?? m.metadata.memory_event_id ?? '') ?? null })),
      };
    } catch (err) {
      logger.warn('Hindsight recall failed', { bankId, error: errorMessage(err) });
      return { status: 'unavailable', bankId, query, memories: [], error: errorMessage(err) };
    }
  }

  async reflect(
    eq: EquipmentRef,
    query: string,
    opts: { context?: string; responseSchema?: Record<string, unknown> } = {},
  ): Promise<ReflectOutcome> {
    const bankId = eq.memory_bank_id ?? this.bankIdFor(eq.id);
    const empty = { bankId, text: null, structured: null, references: [] };
    if (!this.store) return { status: 'disabled', ...empty, error: 'Hindsight is not configured' };
    if (!eq.memory_bank_id) {
      const h = await this.store.health();
      if (!h.ok) return { status: 'unavailable', ...empty, error: h.error ?? 'Hindsight unreachable' };
      return { status: 'ok', ...empty, text: 'No memories have been retained for this item yet.' };
    }
    try {
      const out = await this.store.reflect(bankId, query, opts);
      const refs = await this.resolveReferences(out.basedOn.map((b) => b.documentId));
      return {
        status: 'ok',
        bankId,
        text: out.text,
        structured: out.structured,
        references: out.basedOn.map((b) => ({ text: b.text, ref: b.documentId ? refs.get(b.documentId) ?? null : null })),
      };
    } catch (err) {
      logger.warn('Hindsight reflect failed', { bankId, error: errorMessage(err) });
      return { status: 'unavailable', ...empty, error: errorMessage(err) };
    }
  }

  async bankSize(eq: EquipmentRef): Promise<number | null> {
    if (!this.store || !eq.memory_bank_id) return this.store ? 0 : null;
    try {
      return await this.store.count(eq.memory_bank_id);
    } catch {
      return null;
    }
  }

  async health() {
    if (!this.store) return { configured: false, ok: false };
    const h = await this.store.health();
    return { configured: true, ...h };
  }
}
