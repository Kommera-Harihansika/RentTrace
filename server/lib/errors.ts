import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { logger, errorMessage } from './logger.js';
import { explainDatabaseError } from '../../shared/supabase-ref.js';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'error', public details?: unknown) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, 'bad_request', details);
export const unauthorized = (msg = 'Authentication required') => new HttpError(401, msg, 'unauthorized');
export const forbidden = (msg = 'You do not have permission to do this') => new HttpError(403, msg, 'forbidden');
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`, 'not_found');
export const conflict = (msg: string, details?: unknown) => new HttpError(409, msg, 'conflict', details);

type PgError = { code?: string; constraint?: string; detail?: string };

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'validation_error',
        message: 'Invalid request',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    });
    return;
  }
  const pg = err as PgError;
  if (pg?.code === '23P01' && pg.constraint === 'bookings_no_overlap') {
    res.status(409).json({ error: { code: 'booking_overlap', message: 'This item is already booked for an overlapping period.' } });
    return;
  }
  if (pg?.code === '23505') {
    res.status(409).json({ error: { code: 'duplicate', message: 'A record with these details already exists.' } });
    return;
  }
  if (pg?.code === '23503' || pg?.code === '23514' || pg?.code === '22P02') {
    res.status(400).json({ error: { code: 'constraint_violation', message: 'The request violates a data rule.', details: pg.constraint } });
    return;
  }
  const multerCode = (err as { code?: string })?.code;
  if (multerCode === 'LIMIT_FILE_SIZE' || multerCode === 'LIMIT_FILE_COUNT' || multerCode === 'LIMIT_UNEXPECTED_FILE') {
    res.status(400).json({ error: { code: 'upload_rejected', message: errorMessage(err) } });
    return;
  }
  const dbProblem = explainDatabaseError(err);
  if (dbProblem) {
    logger.error('Database unavailable', { path: req.path, method: req.method, code: (err as { code?: string })?.code, reason: dbProblem });
    res.status(503).json({ error: { code: 'database_unavailable', message: `The RentTrace server cannot reach its database: ${dbProblem} Run \`npm run check:config\` to confirm.` } });
    return;
  }
  logger.error('Unhandled request error', { path: req.path, method: req.method, error: errorMessage(err), stack: (err as Error)?.stack });
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong. The error has been logged.' } });
}

/** Wrap async handlers so thrown errors reach the error middleware (Express 5 also does this natively). */
export const ah =
  <T extends (req: Request, res: Response, next: NextFunction) => Promise<unknown>>(fn: T) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res, next).catch(next);
