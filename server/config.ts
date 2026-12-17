import { z } from 'zod';

const optional = z.string().trim().optional().transform((v) => (v ? v : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  APP_URL: z.string().default('http://localhost:5173'),
  DATABASE_URL: optional,
  SUPABASE_URL: optional,
  SUPABASE_ANON_KEY: optional,
  SUPABASE_SERVICE_ROLE_KEY: optional,
  SUPABASE_STORAGE_BUCKET: z.string().default('equipment-evidence'),
  HINDSIGHT_API_URL: optional,
  HINDSIGHT_API_KEY: optional,
  HINDSIGHT_BANK_PREFIX: z.string().regex(/^[a-z0-9-]{2,30}$/).default('renttrace'),
  GROQ_API_KEY: optional,
  GROQ_TEXT_MODEL: z.string().default('openai/gpt-oss-120b'),
  GROQ_VISION_MODEL: z.string().default('qwen/qwen3.8-27b'),
  CRON_SECRET: optional,
  ERROR_WEBHOOK_URL: optional,
  MEMORY_FLUSH_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}
