import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';

export interface EvidenceStorage {
  upload(path: string, data: Buffer, contentType: string): Promise<void>;
  signedUrl(path: string, expiresInSeconds?: number): Promise<string | null>;
  download(path: string): Promise<Buffer | null>;
  remove(paths: string[]): Promise<void>;
}

export class SupabaseEvidenceStorage implements EvidenceStorage {
  private client: SupabaseClient;
  constructor(url: string, serviceRoleKey: string, private bucket: string) {
    this.client = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  async upload(path: string, data: Buffer, contentType: string) {
    const { error } = await this.client.storage.from(this.bucket).upload(path, data, { contentType, upsert: false });
    if (error) throw new Error(`Storage upload failed: ${error.message}`);
  }
  async signedUrl(path: string, expiresInSeconds = 3600) {
    const { data, error } = await this.client.storage.from(this.bucket).createSignedUrl(path, expiresInSeconds);
    if (error) return null;
    return data.signedUrl;
  }
  async download(path: string) {
    const { data, error } = await this.client.storage.from(this.bucket).download(path);
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  }
  async remove(paths: string[]) {
    if (paths.length) await this.client.storage.from(this.bucket).remove(paths);
  }
}

const MAGIC: Array<{ mime: string; ext: string; test: (b: Buffer) => boolean }> = [
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
];

/** Detects the real image type from file bytes; the client-supplied mimetype is never trusted. */
export function sniffImage(buf: Buffer): { mime: string; ext: string } | null {
  const hit = MAGIC.find((m) => m.test(buf));
  return hit ? { mime: hit.mime, ext: hit.ext } : null;
}

export function evidencePath(parts: { shopId: string; equipmentId: string; scope: string; scopeId?: string; ext: string }) {
  const safe = (s: string) => s.replace(/[^a-zA-Z0-9-]/g, '');
  return [safe(parts.shopId), safe(parts.equipmentId), safe(parts.scope), parts.scopeId ? safe(parts.scopeId) : 'general', `${randomUUID()}.${parts.ext}`].join('/');
}
