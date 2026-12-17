import { z } from 'zod';

/** Structured result of comparing a returned item against its previous recorded condition. */
export const comparisonSchema = z.object({
  summary: z.string().min(1).max(2000),
  image_quality: z.enum(['good', 'limited', 'unusable']).catch('limited'),
  findings: z
    .array(
      z.object({
        location: z.string().min(1).max(200),
        description: z.string().min(1).max(1000),
        classification: z.enum(['previously_recorded', 'possible_new', 'uncertain']),
        matched_known_damage: z.string().max(10).nullable().optional().transform((v) => v ?? null),
        confidence: z.coerce.number().min(0).max(1),
        severity: z.enum(['minor', 'moderate', 'major', 'critical']).catch('minor'),
        evidence: z.string().max(500).optional().default(''),
      }),
    )
    .max(20)
    .default([]),
  known_damage_not_visible: z.array(z.string().max(10)).max(30).default([]),
  recommendations: z.array(z.string().max(500)).max(10).default([]),
  limitations: z.array(z.string().max(500)).max(10).default([]),
});
export type ComparisonResult = z.infer<typeof comparisonSchema>;

export const answerSchema = z.object({
  answer: z.string().min(1).max(4000),
  citations: z.array(z.string().max(10)).max(30).default([]),
  confidence: z.enum(['high', 'medium', 'low']).catch('medium'),
  insufficient_history: z.boolean().default(false),
});
export type AnswerResult = z.infer<typeof answerSchema>;

export const alertsSchema = z.object({
  risk_level: z.enum(['low', 'medium', 'high']).catch('medium'),
  alerts: z
    .array(
      z.object({
        severity: z.enum(['info', 'warning', 'critical']).catch('info'),
        message: z.string().min(1).max(500),
        citations: z.array(z.string().max(10)).max(10).default([]),
      }),
    )
    .max(12)
    .default([]),
  inspection_checklist: z.array(z.string().max(300)).max(15).default([]),
  recurring_patterns: z.array(z.string().max(500)).max(10).default([]),
  repair_effectiveness: z.array(z.string().max(500)).max(10).default([]),
});
export type AlertsResult = z.infer<typeof alertsSchema>;

export interface KeyedText {
  key: string;
  text: string;
  date?: string | null;
}

export interface ImageInput {
  label: string; // e.g. "PREVIOUS-1 (pre-rental inspection 2026-11-02)"
  mime: string;
  data: Buffer;
}

export interface ComparisonInput {
  asset: string;
  name: string;
  previous: { inspectionLabel: string | null; condition: string | null; notes: string | null };
  knownDamage: KeyedText[]; // keys D1..Dn, authoritative from the database
  current: { condition: string | null; notes: string | null; staffObservations: string[]; missingAccessories: string[] };
  memories: KeyedText[]; // keys M1..Mn, recalled from Hindsight
  images: ImageInput[];
}

export interface AiProvider {
  readonly textModel: string;
  readonly visionModel: string;
  compareCondition(input: ComparisonInput): Promise<ComparisonResult>;
  answerQuestion(input: { asset: string; name: string; question: string; memories: KeyedText[]; facts: KeyedText[] }): Promise<AnswerResult>;
  preRentalAlerts(input: { asset: string; name: string; memories: KeyedText[]; facts: KeyedText[]; reflection: string | null }): Promise<AlertsResult>;
}

export class AiUnavailableError extends Error {}
