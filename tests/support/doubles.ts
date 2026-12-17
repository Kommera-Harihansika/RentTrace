/**
 * TEST DOUBLES — used only by the automated test suite, never by the application.
 * Auth and Storage doubles stand in for Supabase (not reachable from CI); the AI double gives
 * deterministic answers so assertions are stable. Memory uses the REAL Hindsight client
 * against a local Hindsight server when HINDSIGHT_TEST_URL is reachable.
 */
import type { AuthAdmin, AuthVerifier } from '../../server/lib/auth.js';
import type { EvidenceStorage } from '../../server/lib/storage.js';
import type { AiProvider, ComparisonInput, ComparisonResult } from '../../server/ai/provider.js';
import { AiUnavailableError } from '../../server/ai/provider.js';
import type { MemoryStore } from '../../server/memory/store.js';
import { MemoryUnavailableError } from '../../server/memory/store.js';

export class TokenAuth implements AuthVerifier, AuthAdmin {
  constructor(private createAuthUser?: (email: string, fullName: string, shopSlug?: string) => Promise<string>) {}
  async verify(token: string) {
    const m = /^test-token:([0-9a-f-]{36})$/.exec(token);
    return m ? { id: m[1], email: null } : null;
  }
  async createUser(input: { email: string; password: string; fullName: string; shopSlug?: string }) {
    if (!this.createAuthUser) throw new Error('not supported');
    return this.createAuthUser(input.email, input.fullName, input.shopSlug);
  }
  async deleteUser() {}
}

export class MemoryStorage implements EvidenceStorage {
  files = new Map<string, { data: Buffer; type: string }>();
  async upload(path: string, data: Buffer, contentType: string) {
    if (this.files.has(path)) throw new Error('exists');
    this.files.set(path, { data, type: contentType });
  }
  async signedUrl(path: string) {
    return this.files.has(path) ? `https://storage.test/${path}?token=signed` : null;
  }
  async download(path: string) {
    return this.files.get(path)?.data ?? null;
  }
  async remove(paths: string[]) {
    paths.forEach((p) => this.files.delete(p));
  }
}

/** Deterministic stand-in for the Groq vision model: reads image labels (captions) and known-damage text. */
export class ScriptedAi implements AiProvider {
  readonly textModel = 'test-text';
  readonly visionModel = 'test-vision';
  calls: ComparisonInput[] = [];
  async compareCondition(input: ComparisonInput): Promise<ComparisonResult> {
    this.calls.push(input);
    const findings: ComparisonResult['findings'] = [];
    for (const k of input.knownDamage) {
      findings.push({ location: k.text.split(':')[0], description: 'Matches the previously recorded mark', classification: 'previously_recorded', matched_known_damage: k.key, confidence: 0.9, severity: 'minor', evidence: 'photo 1' });
    }
    if (input.images.some((i) => /crack/i.test(i.label))) {
      findings.push({ location: 'screen, lower-left corner', description: 'Hairline crack not present in previous photos', classification: 'possible_new', matched_known_damage: null, confidence: 0.72, severity: 'moderate', evidence: 'current photo' });
    }
    return {
      summary: `Compared ${input.images.length} photo(s) with ${input.knownDamage.length} known damage record(s).`,
      image_quality: 'good',
      findings,
      known_damage_not_visible: [],
      recommendations: ['Investigate possible new damage in person', 'Do not charge for previously recorded damage'],
      limitations: ['Photos may not show every angle'],
    };
  }
  async answerQuestion(input: { question: string; memories: { key: string; text: string }[]; facts: { key: string; text: string }[] }) {
    const hit = input.memories.find((m) => /scratch|crack|repair/i.test(m.text));
    return {
      answer: hit ? `According to the history: ${hit.text}` : 'The history does not contain this information.',
      citations: hit ? [hit.key, input.facts[0]?.key].filter(Boolean) as string[] : [],
      confidence: hit ? ('medium' as const) : ('low' as const),
      insufficient_history: !hit,
    };
  }
  async preRentalAlerts(input: { memories: { key: string; text: string }[]; facts: { key: string; text: string }[] }) {
    const verified = input.memories.filter((m) => /VERIFIED|CONFIRMED/i.test(m.text));
    return {
      risk_level: verified.length ? ('high' as const) : ('low' as const),
      alerts: verified.map((m) => ({ severity: 'warning' as const, message: `Check: ${m.text.slice(0, 120)}`, citations: [m.key] })),
      inspection_checklist: ['Photograph all known damage before handover'],
      recurring_patterns: [],
      repair_effectiveness: [],
    };
  }
}

export class FailingAi implements AiProvider {
  readonly textModel = 'down';
  readonly visionModel = 'down';
  async compareCondition(): Promise<never> {
    throw new AiUnavailableError('Groq request failed: 503 Service Unavailable');
  }
  async answerQuestion(): Promise<never> {
    throw new AiUnavailableError('Groq request failed: 503');
  }
  async preRentalAlerts(): Promise<never> {
    throw new AiUnavailableError('Groq request failed: 503');
  }
}

/** Simulates Hindsight being unreachable (network down). Can be switched back on to test recovery. */
export class FlakyMemoryStore implements MemoryStore {
  readonly name = 'flaky';
  down = true;
  constructor(private inner: MemoryStore) {}
  private check() {
    if (this.down) throw new MemoryUnavailableError('Hindsight unreachable: connect ECONNREFUSED');
  }
  async ensureBank(...a: Parameters<MemoryStore['ensureBank']>) { this.check(); return this.inner.ensureBank(...a); }
  async retain(...a: Parameters<MemoryStore['retain']>) { this.check(); return this.inner.retain(...a); }
  async recall(...a: Parameters<MemoryStore['recall']>) { this.check(); return this.inner.recall(...a); }
  async reflect(...a: Parameters<MemoryStore['reflect']>) { this.check(); return this.inner.reflect(...a); }
  async count(...a: Parameters<MemoryStore['count']>) { this.check(); return this.inner.count(...a); }
  async health() { return this.down ? { ok: false, error: 'down' } : this.inner.health(); }
}
