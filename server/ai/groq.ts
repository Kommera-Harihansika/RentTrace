import Groq from 'groq-sdk';
import sharp from 'sharp';
import type { z } from 'zod';
import {
  AiUnavailableError,
  alertsSchema,
  answerSchema,
  comparisonSchema,
  type AiProvider,
  type ComparisonInput,
  type KeyedText,
} from './provider.js';

const MAX_IMAGES = 3; // Groq vision limit per request for the configured model

/** Extract the JSON object from a model reply, tolerating <think> blocks or code fences. */
export function extractJson(raw: string): unknown {
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('Model did not return JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

const fmt = (items: KeyedText[]) =>
  items.length ? items.map((m) => `[${m.key}]${m.date ? ` (${m.date.slice(0, 10)})` : ''} ${m.text}`).join('\n') : '(none)';

export async function prepareImage(data: Buffer): Promise<string> {
  const out = await sharp(data).rotate().resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  return `data:image/jpeg;base64,${out.toString('base64')}`;
}

export class GroqAi implements AiProvider {
  private client: Groq;
  constructor(apiKey: string, readonly textModel: string, readonly visionModel: string) {
    this.client = new Groq({ apiKey, timeout: 60_000, maxRetries: 1 });
  }

  private async complete<T>(schema: z.ZodType<T>, model: string, messages: Groq.Chat.ChatCompletionMessageParam[], maxTokens = 1800): Promise<T> {
    let content: string;
    try {
      const res = await this.client.chat.completions.create({
        model,
        messages,
        temperature: 0.1,
        max_completion_tokens: maxTokens,
        response_format: { type: 'json_object' },
      });
      content = res.choices[0]?.message?.content ?? '';
    } catch (err) {
      throw new AiUnavailableError(`Groq request failed: ${(err as Error).message}`);
    }
    try {
      return schema.parse(extractJson(content));
    } catch (err) {
      throw new AiUnavailableError(`Groq returned an unusable response: ${(err as Error).message}`);
    }
  }

  async compareCondition(input: ComparisonInput) {
    const images = input.images.slice(0, MAX_IMAGES);
    const prepared = await Promise.all(images.map((i) => prepareImage(i.data)));
    const system =
      'You assist rental-shop staff in comparing an item\'s condition at return against its previously recorded condition. ' +
      'You never decide liability. You only report what is visible and how it relates to KNOWN damage records. ' +
      'Rules: (1) A visible mark that plausibly matches a known damage record (same location, similar description) is "previously_recorded" and you must give its key (e.g. "D1"). ' +
      '(2) Something visible that does NOT match any known record is "possible_new" — never call it confirmed. ' +
      '(3) If photos are unclear or the angle does not show the area, use "uncertain" and lower confidence. ' +
      '(4) Confidence is 0..1 and must reflect photo quality and ambiguity; above 0.85 only for clearly visible, unambiguous marks. ' +
      '(5) Use staff observations as additional evidence but do not assume they are correct. ' +
      'Reply ONLY with a JSON object: {"summary": string, "image_quality": "good"|"limited"|"unusable", "findings": [{"location": string, "description": string, "classification": "previously_recorded"|"possible_new"|"uncertain", "matched_known_damage": "D#"|null, "confidence": number, "severity": "minor"|"moderate"|"major"|"critical", "evidence": string}], "known_damage_not_visible": ["D#"], "recommendations": [string], "limitations": [string]}';
    const text =
      `ITEM: ${input.asset} — ${input.name}\n\n` +
      `PREVIOUS RECORDED CONDITION (${input.previous.inspectionLabel ?? 'no earlier inspection'}): grade ${input.previous.condition ?? 'unknown'}. Notes: ${input.previous.notes ?? 'none'}\n` +
      `KNOWN DAMAGE RECORDS (authoritative database):\n${fmt(input.knownDamage)}\n\n` +
      `ITEM MEMORY RECALLED FROM HINDSIGHT (history of this exact unit):\n${fmt(input.memories)}\n\n` +
      `CURRENT RETURN INSPECTION: grade given by staff ${input.current.condition ?? 'not graded'}. Notes: ${input.current.notes ?? 'none'}. ` +
      `Staff observations: ${input.current.staffObservations.join('; ') || 'none'}. Missing accessories: ${input.current.missingAccessories.join(', ') || 'none'}.\n\n` +
      `PHOTOS (in order): ${images.map((i, n) => `#${n + 1} ${i.label}`).join('; ') || 'NO PHOTOS PROVIDED — base findings only on text and say so in limitations.'}` +
      (input.images.length > MAX_IMAGES ? `\n(${input.images.length - MAX_IMAGES} further photo(s) were not sent due to the model's image limit; mention this as a limitation.)` : '');

    const content: Groq.Chat.ChatCompletionContentPart[] = [{ type: 'text', text }];
    prepared.forEach((url) => content.push({ type: 'image_url', image_url: { url } }));
    const model = prepared.length ? this.visionModel : this.textModel;
    return this.complete(comparisonSchema, model, [
      { role: 'system', content: system },
      { role: 'user', content: prepared.length ? content : text },
    ], 2200);
  }

  async answerQuestion(input: { asset: string; name: string; question: string; memories: KeyedText[]; facts: KeyedText[] }) {
    const system =
      'You are the "Ask Equipment Memory" assistant for a rental shop. Answer ONLY from the provided memories (M#, recalled from the item\'s Hindsight memory bank) and database facts (F#). ' +
      'Cite every claim with the keys you used. If the history does not contain the answer, say so plainly and set insufficient_history true. ' +
      'Clearly label anything that was only an unverified AI suggestion. Never assign blame to a customer unless a human verified it. ' +
      'Reply ONLY with JSON: {"answer": string, "citations": ["M1","F2"], "confidence": "high"|"medium"|"low", "insufficient_history": boolean}';
    const user =
      `ITEM: ${input.asset} — ${input.name}\nQUESTION: ${input.question}\n\nMEMORIES:\n${fmt(input.memories)}\n\nDATABASE FACTS:\n${fmt(input.facts)}`;
    return this.complete(answerSchema, this.textModel, [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ]);
  }

  async preRentalAlerts(input: { asset: string; name: string; memories: KeyedText[]; facts: KeyedText[]; reflection: string | null }) {
    const system =
      'You prepare a pre-rental briefing for shop staff about ONE physical rental item, using its recalled history. ' +
      'Produce specific, actionable alerts (e.g. "Photograph the left-side scratch (D-record) so it is not charged to the next customer"). ' +
      'Every alert must cite the memory (M#) or fact (F#) it comes from. Prefer verified outcomes over unverified AI suggestions and say which is which. ' +
      'Reply ONLY with JSON: {"risk_level": "low"|"medium"|"high", "alerts": [{"severity": "info"|"warning"|"critical", "message": string, "citations": [string]}], "inspection_checklist": [string], "recurring_patterns": [string], "repair_effectiveness": [string]}';
    const user =
      `ITEM: ${input.asset} — ${input.name}\n\nHINDSIGHT REFLECTION:\n${input.reflection ?? '(reflection unavailable)'}\n\nMEMORIES:\n${fmt(input.memories)}\n\nDATABASE FACTS:\n${fmt(input.facts)}`;
    return this.complete(alertsSchema, this.textModel, [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ]);
  }
}
