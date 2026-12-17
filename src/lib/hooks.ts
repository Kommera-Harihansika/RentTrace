import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';

/** Fetch helper with loading / error / reload. Keeps previous data while reloading (no flicker on realtime refresh). */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fnRef.current());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, loading, reload, setData };
}

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'disabled';

/**
 * Supabase Realtime subscription to application tables (RLS-filtered on the server).
 * - Debounces bursts of changes into one refresh.
 * - On CHANNEL_ERROR / TIMED_OUT / CLOSED it backs off and resubscribes.
 * - After any reconnect it refetches, so changes missed while offline are not lost.
 * Hindsight memory is NOT streamed here; memory is read on demand through the API.
 */
export function useRealtime(tables: string[], onChange: () => void, key = 'default') {
  const [state, setState] = useState<ConnectionState>(supabase ? 'connecting' : 'disabled');
  const cb = useRef(onChange);
  cb.current = onChange;
  const tableKey = tables.join(',');

  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    let channel: RealtimeChannel | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    let disposed = false;
    let everLive = false;

    const fire = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => cb.current(), 400);
    };

    const subscribe = () => {
      if (disposed) return;
      channel = client.channel(`rt-${key}-${tableKey}-${Math.random().toString(36).slice(2, 8)}`);
      for (const t of tableKey.split(',')) channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, fire);
      channel.subscribe((status) => {
        if (disposed) return;
        if (status === 'SUBSCRIBED') {
          if (everLive || attempts > 0) fire(); // catch up on anything missed while disconnected
          everLive = true;
          attempts = 0;
          setState('live');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          setState(navigator.onLine ? 'reconnecting' : 'offline');
          if (channel) void client.removeChannel(channel);
          channel = null;
          const delay = Math.min(30000, 1000 * 2 ** attempts++);
          if (retry) clearTimeout(retry);
          retry = setTimeout(subscribe, delay);
        }
      });
    };
    subscribe();
    const online = () => {
      attempts = 0;
      if (!channel) subscribe();
      fire();
    };
    const offline = () => setState('offline');
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    return () => {
      disposed = true;
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      if (timer) clearTimeout(timer);
      if (retry) clearTimeout(retry);
      if (channel) void client.removeChannel(channel);
    };
  }, [tableKey, key]);

  return state;
}
