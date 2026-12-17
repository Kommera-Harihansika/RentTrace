import { HindsightClient, HindsightError, type RecallResult, type ReflectResponse } from '@vectorize-io/hindsight-client';

/**
 * Thin, typed boundary around the official Hindsight client.
 * Only methods that exist in @vectorize-io/hindsight-client are used:
 *   createBank, retain, recall, reflect, listMemories, getVersion.
 */
export interface RetainInput {
  content: string;
  documentId: string;
  timestamp: string;
  context: string;
  metadata: Record<string, string>;
  tags: string[];
}

export interface RecalledMemory {
  id: string;
  text: string;
  type: string | null;
  documentId: string | null;
  occurredAt: string | null;
  metadata: Record<string, string>;
  tags: string[];
}

export interface ReflectOutput {
  text: string;
  structured: Record<string, unknown> | null;
  basedOn: Array<{ id: string | null; text: string; documentId: string | null; type: string | null }>;
}

export interface MemoryStore {
  readonly name: string;
  ensureBank(bankId: string, profile: { reflectMission: string; retainMission: string }): Promise<void>;
  retain(bankId: string, input: RetainInput): Promise<void>;
  recall(bankId: string, query: string, opts?: { maxTokens?: number; types?: string[] }): Promise<RecalledMemory[]>;
  reflect(bankId: string, query: string, opts?: { context?: string; responseSchema?: Record<string, unknown> }): Promise<ReflectOutput>;
  count(bankId: string): Promise<number>;
  health(): Promise<{ ok: boolean; version?: string; reflect?: boolean; error?: string }>;
}

export class MemoryUnavailableError extends Error {
  constructor(message: string, public statusCode?: number) {
    super(message);
  }
}

function wrap(err: unknown): MemoryUnavailableError {
  if (err instanceof HindsightError) return new MemoryUnavailableError(`Hindsight error: ${err.message}`, err.statusCode);
  if (err instanceof Error) return new MemoryUnavailableError(`Hindsight unreachable: ${err.message}`);
  return new MemoryUnavailableError('Hindsight unreachable');
}

function toRecalled(r: RecallResult): RecalledMemory {
  const anyR = r as RecallResult & { tags?: string[] | null };
  return {
    id: r.id,
    text: r.text,
    type: r.type ?? null,
    documentId: r.document_id ?? null,
    occurredAt: r.occurred_start ?? r.mentioned_at ?? null,
    metadata: r.metadata ?? {},
    tags: anyR.tags ?? [],
  };
}

export class HindsightMemoryStore implements MemoryStore {
  readonly name = 'hindsight';
  private client: HindsightClient;
  private knownBanks = new Set<string>();

  constructor(baseUrl: string, apiKey?: string, private timeoutMs = 20000) {
    this.client = new HindsightClient({ baseUrl, apiKey, userAgent: 'renttrace/1.0', maxAttempts: 2 });
  }

  private signal() {
    return AbortSignal.timeout(this.timeoutMs);
  }

  async ensureBank(bankId: string, profile: { reflectMission: string; retainMission: string }) {
    if (this.knownBanks.has(bankId)) return;
    try {
      // createBank is "create or update", so calling it again is safe and idempotent.
      await this.client.createBank(bankId, {
        reflectMission: profile.reflectMission,
        retainMission: profile.retainMission,
        signal: this.signal(),
      });
      this.knownBanks.add(bankId);
    } catch (err) {
      throw wrap(err);
    }
  }

  async retain(bankId: string, input: RetainInput) {
    try {
      // documentId = memory_events.id. With updateMode 'replace', a retried or duplicated
      // retain replaces the same document instead of creating a second memory.
      await this.client.retain(bankId, input.content, {
        documentId: input.documentId,
        timestamp: input.timestamp,
        context: input.context,
        metadata: input.metadata,
        tags: input.tags,
        updateMode: 'replace',
        signal: this.signal(),
      });
    } catch (err) {
      throw wrap(err);
    }
  }

  async recall(bankId: string, query: string, opts: { maxTokens?: number; types?: string[] } = {}) {
    try {
      const res = await this.client.recall(bankId, query, {
        budget: 'mid',
        maxTokens: opts.maxTokens ?? 3000,
        types: opts.types,
        signal: this.signal(),
      });
      return res.results.map(toRecalled);
    } catch (err) {
      if (err instanceof HindsightError && err.statusCode === 404) return [];
      throw wrap(err);
    }
  }

  async reflect(bankId: string, query: string, opts: { context?: string; responseSchema?: Record<string, unknown> } = {}) {
    try {
      const res: ReflectResponse = await this.client.reflect(bankId, query, {
        budget: 'mid',
        context: opts.context,
        responseSchema: opts.responseSchema,
        includeFacts: true,
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, 60000)),
      });
      return {
        text: res.text,
        structured: (res.structured_output as Record<string, unknown> | null | undefined) ?? null,
        basedOn: (res.based_on?.memories ?? []).map((m) => ({
          id: m.id ?? null,
          text: m.text,
          documentId: m.document_id ?? null,
          type: m.type ?? null,
        })),
      };
    } catch (err) {
      throw wrap(err);
    }
  }

  async count(bankId: string) {
    try {
      const res = await this.client.listMemories(bankId, { limit: 1, signal: this.signal() });
      return (res as { total?: number }).total ?? 0;
    } catch (err) {
      if (err instanceof HindsightError && err.statusCode === 404) return 0;
      throw wrap(err);
    }
  }

  async health() {
    try {
      const v = await this.client.getVersion({ signal: AbortSignal.timeout(5000) });
      return { ok: true, version: v.api_version };
    } catch (err) {
      return { ok: false, error: wrap(err).message };
    }
  }
}
