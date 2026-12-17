import { previewMode, supabase } from './supabase';

const BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: unknown) {
    super(message);
  }
}

async function token() {
  if (previewMode) return localStorage.getItem('rt_preview_token');
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  return data.session?.access_token ?? null;
}

async function request<T>(method: string, path: string, body?: unknown, isForm = false): Promise<T> {
  const t = await token();
  const headers: Record<string, string> = {};
  if (t) headers.Authorization = `Bearer ${t}`;
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${BASE}/api${path}`, { method, headers, body: isForm ? (body as FormData) : body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, 'Network error — check your connection and try again.');
  }
  const text = await res.text();
  const json = text ? (() => { try { return JSON.parse(text); } catch { return null; } })() : null;
  if (!res.ok) {
    const e = json?.error;
    const detail = Array.isArray(e?.details) ? `: ${e.details.map((d: { path: string; message: string }) => `${d.path} ${d.message}`).join('; ')}` : '';
    throw new ApiError(res.status, (e?.message ?? `Request failed (${res.status})`) + detail, e?.code, e?.details);
  }
  return json as T;
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, body?: unknown) => request<T>('POST', p, body ?? {}),
  patch: <T>(p: string, body: unknown) => request<T>('PATCH', p, body),
  del: <T>(p: string) => request<T>('DELETE', p),
  upload: <T>(p: string, files: File[], captions: string[] = []) => {
    const fd = new FormData();
    files.forEach((f, i) => {
      fd.append('images', f);
      fd.append('caption', captions[i] ?? '');
    });
    return request<T>('POST', p, fd, true);
  },
};
