type Level = 'debug' | 'info' | 'warn' | 'error';

let errorWebhook: string | undefined;
export function configureErrorMonitoring(webhookUrl?: string) {
  errorWebhook = webhookUrl;
}

function emit(level: Level, msg: string, meta?: Record<string, unknown>) {
  if (process.env.NODE_ENV === 'test' && level !== 'error' && !process.env.LOG_IN_TESTS) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...meta });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (msg: string, meta?: Record<string, unknown>) => emit('debug', msg, meta),
  info: (msg: string, meta?: Record<string, unknown>) => emit('info', msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => emit('warn', msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => {
    emit('error', msg, meta);
    if (errorWebhook) {
      // Fire-and-forget error report; never let monitoring failures affect requests.
      fetch(errorWebhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `[RentTrace] ${msg}`, meta }),
        signal: AbortSignal.timeout(3000),
      }).catch(() => undefined);
    }
  },
};

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === 'string' ? err : JSON.stringify(err);
}
