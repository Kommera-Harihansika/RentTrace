import type { NextFunction, Request, Response } from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Db } from './db.js';
import { one } from './db.js';
import { forbidden, unauthorized, HttpError } from './errors.js';
import { logger } from './logger.js';

export type Role = 'admin' | 'staff' | 'customer';

export interface AuthUser {
  id: string;
  email: string | null;
  role: Role;
  shopId: string;
  fullName: string;
}

export interface AuthVerifier {
  /** Validates an access token issued by Supabase Auth; returns the auth user id or null. */
  verify(token: string): Promise<{ id: string; email: string | null } | null>;
}

export interface AuthAdmin {
  createUser(input: { email: string; password: string; fullName: string; shopSlug?: string }): Promise<string>;
  deleteUser(id: string): Promise<void>;
}

/** Supabase-backed verification: the token is checked by Supabase Auth itself (signature, expiry, revocation). */
export class SupabaseAuth implements AuthVerifier, AuthAdmin {
  private admin: SupabaseClient;
  constructor(url: string, serviceRoleKey: string) {
    this.admin = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  async verify(token: string) {
    const { data, error } = await this.admin.auth.getUser(token);
    if (error || !data.user) {
      // Logged (never the token itself) so a project/key mismatch is visible in the API terminal.
      logger.warn('Supabase rejected an access token', { reason: error?.message ?? 'no user', status: error?.status });
      return null;
    }
    return { id: data.user.id, email: data.user.email ?? null };
  }
  async createUser(input: { email: string; password: string; fullName: string; shopSlug?: string }) {
    const { data, error } = await this.admin.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: { full_name: input.fullName, shop_slug: input.shopSlug },
    });
    if (error || !data.user) throw new HttpError(400, error?.message ?? 'Could not create user', 'auth_error');
    return data.user.id;
  }
  async deleteUser(id: string) {
    await this.admin.auth.admin.deleteUser(id);
  }
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

export function authenticate(db: Db, verifier: AuthVerifier) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!token) return next(unauthorized());
      const verified = await verifier.verify(token);
      if (!verified) return next(unauthorized('Session expired or invalid. Please sign in again.'));
      const profile = await one<{ id: string; role: Role; shop_id: string; full_name: string; email: string | null }>(
        db,
        'select id, role, shop_id, full_name, email from public.profiles where id = $1',
        [verified.id],
      );
      if (!profile) {
        logger.warn('Signed-in user has no profile row', { userId: verified.id });
        return next(forbidden('No RentTrace profile exists for this account. Check that DATABASE_URL belongs to the same Supabase project as SUPABASE_URL and that the migrations ran on it (npm run check:config).'));
      }
      req.user = {
        id: profile.id,
        email: verified.email ?? profile.email,
        role: profile.role,
        shopId: profile.shop_id,
        fullName: profile.full_name,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden());
    next();
  };

export const isStaff = (u: AuthUser) => u.role === 'admin' || u.role === 'staff';

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
