import type { AppConfig } from './config.js';
import type { Db } from './lib/db.js';
import type { AuthAdmin, AuthVerifier } from './lib/auth.js';
import type { EvidenceStorage } from './lib/storage.js';
import type { MemoryService } from './memory/service.js';
import type { AiProvider } from './ai/provider.js';

export interface AppDeps {
  config: AppConfig;
  db: Db;
  auth: AuthVerifier;
  authAdmin: AuthAdmin | null;
  storage: EvidenceStorage;
  memory: MemoryService;
  ai: AiProvider | null;
}
