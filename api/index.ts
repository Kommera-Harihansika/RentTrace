// Vercel serverless entry point: every /api/* request is rewritten here (see vercel.json).
import { createApp } from '../server/app.js';
import { buildDeps } from '../server/bootstrap.js';

const app = createApp(buildDeps());
export default app;
