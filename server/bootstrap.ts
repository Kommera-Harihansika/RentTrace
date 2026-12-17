import { loadConfig, type AppConfig } from './config.js';
import { createPool } from './lib/db.js';
import { SupabaseAuth } from './lib/auth.js';
import { SupabaseEvidenceStorage } from './lib/storage.js';
import { HindsightMemoryStore } from './memory/store.js';
import { MemoryService } from './memory/service.js';
import { GroqAi } from './ai/groq.js';
import { configureErrorMonitoring, logger } from './lib/logger.js';
import type { AppDeps } from './deps.js';
import { supabaseConfigWarnings } from '../shared/supabase-ref.js';

/** Builds production dependencies from environment variables. Missing AI keys degrade features; they never fake them. */
export function buildDeps(config: AppConfig = loadConfig()): AppDeps {
  configureErrorMonitoring(config.ERROR_WEBHOOK_URL);
  const missing = (['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'] as const).filter((k) => !config[k]);
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  // Catch the most common setup mistake early: values copied from two different Supabase projects.
  for (const w of supabaseConfigWarnings({ ...config, VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY })) {
    logger.error(`CONFIG PROBLEM: ${w}`);
  }
  const db = createPool(config.DATABASE_URL!);
  const supaAuth = new SupabaseAuth(config.SUPABASE_URL!, config.SUPABASE_SERVICE_ROLE_KEY!);
  const store = config.HINDSIGHT_API_URL ? new HindsightMemoryStore(config.HINDSIGHT_API_URL, config.HINDSIGHT_API_KEY) : null;
  if (!store) logger.warn('HINDSIGHT_API_URL not set: memory events will be queued in the outbox but not retained');
  const ai = config.GROQ_API_KEY ? new GroqAi(config.GROQ_API_KEY, config.GROQ_TEXT_MODEL, config.GROQ_VISION_MODEL) : null;
  if (!ai) logger.warn('GROQ_API_KEY not set: AI image analysis and assistant answers are disabled');
  return {
    config,
    db,
    auth: supaAuth,
    authAdmin: supaAuth,
    storage: new SupabaseEvidenceStorage(config.SUPABASE_URL!, config.SUPABASE_SERVICE_ROLE_KEY!, config.SUPABASE_STORAGE_BUCKET),
    memory: new MemoryService(db, store, { bankPrefix: config.HINDSIGHT_BANK_PREFIX, flushTimeoutMs: config.MEMORY_FLUSH_TIMEOUT_MS }),
    ai,
  };
}
