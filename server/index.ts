import 'dotenv/config';
import { createApp } from './app.js';
import { buildDeps } from './bootstrap.js';
import { logger } from './lib/logger.js';

const deps = buildDeps();
const app = createApp(deps);
app.listen(deps.config.PORT, () => logger.info(`RentTrace API listening on http://localhost:${deps.config.PORT}`));

process.on('unhandledRejection', (reason) => logger.error('Unhandled rejection', { reason: String(reason) }));
