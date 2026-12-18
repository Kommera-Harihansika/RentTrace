import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import type { AppDeps } from './deps.js';
import { refFromProjectUrl, supabaseConfigWarnings } from '../shared/supabase-ref.js';
import { authenticate } from './lib/auth.js';
import { errorHandler } from './lib/errors.js';
import { equipmentRoutes } from './routes/equipment.js';
import { bookingRoutes } from './routes/bookings.js';
import { inspectionRoutes } from './routes/inspections.js';
import { damageRoutes, repairRoutes } from './routes/damage-repairs.js';
import { disputeRoutes } from './routes/disputes.js';
import { memoryRoutes, preRentalBriefRoute } from './routes/memory.js';
import { dashboardRoutes, userRoutes } from './routes/dashboard.js';
import { renterPhotoRoutes } from './routes/renter-photos.js';

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors({ origin: deps.config.NODE_ENV === 'production' ? deps.config.APP_URL : true, credentials: false }));
  app.use(express.json({ limit: '1mb' }));

  if (deps.config.NODE_ENV !== 'test') {
    app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));
    app.use(['/api/equipment/:id/memory/ask', '/api/inspections/:id/analyze'], rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false }));
  }

  app.get('/api/health', async (_req, res) => {
    const started = Date.now();
    const dbOk = await deps.db.query('select 1').then(() => true).catch(() => false);
    const hindsight = await deps.memory.health();
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      database: dbOk,
      hindsight,
      ai: deps.ai ? { configured: true, text_model: deps.ai.textModel, vision_model: deps.ai.visionModel } : { configured: false },
      // Public project ref + mismatch warnings only; never keys or passwords.
      supabase_project: refFromProjectUrl(deps.config.SUPABASE_URL),
      config_warnings: supabaseConfigWarnings(deps.config),
      latency_ms: Date.now() - started,
    });
  });

  const auth = authenticate(deps.db, deps.auth);
  const authUnlessCron = (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? '';
    if (deps.config.CRON_SECRET && header === `Bearer ${deps.config.CRON_SECRET}`) return next();
    return auth(req, res, next);
  };

  const memory = memoryRoutes(deps);
  app.use('/api/memory', authUnlessCron, memory.root);
  app.use('/api', auth);
  app.use('/api', userRoutes(deps));
  app.use('/api/dashboard', dashboardRoutes(deps));
  app.use('/api/equipment/:id/memory', memory.item);
  app.use('/api/equipment', equipmentRoutes(deps));
  app.use('/api/bookings', preRentalBriefRoute(deps));
  app.use('/api/bookings', renterPhotoRoutes(deps));
  app.use('/api/bookings', bookingRoutes(deps));
  app.use('/api/inspections', inspectionRoutes(deps));
  app.use('/api/damage', damageRoutes(deps));
  app.use('/api/repairs', repairRoutes(deps));
  app.use('/api/disputes', disputeRoutes(deps));

  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'API route not found' } }));
  app.use(errorHandler);
  return app;
}
