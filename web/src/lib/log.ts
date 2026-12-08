// Structured JSON logs (one line per event, read by Vercel / any log drain) with the request id that
// proxy.ts puts on every request. Errors also go to Sentry when SENTRY_DSN is set, through Sentry's
// plain HTTP envelope endpoint (no SDK).
import { randomUUID } from 'node:crypto';
import { headers } from 'next/headers';

type Level = 'debug' | 'info' | 'warn' | 'error';
type Data = Record<string, unknown>;

export const REQUEST_ID_HEADER = 'x-request-id';

/** The current request's id, or undefined outside a request (scripts, tests). */
export async function requestId(): Promise<string | undefined> {
  try { return (await headers()).get(REQUEST_ID_HEADER) ?? undefined; } catch { return undefined; }
}

export function log(level: Level, msg: string, data: Data = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...data });
  if (level === 'error') console.error(line); else if (level === 'warn') console.warn(line); else console.log(line);
}

export const errorInfo = (e: unknown) =>
  e instanceof Error ? { name: e.name, message: e.message, stack: e.stack?.split('\n').slice(0, 8).join('\n') } : { message: String(e) };

/** Logs an unexpected error with the request id, stores it for /platform/errors and reports it to Sentry. Never throws. */
export async function logError(msg: string, e: unknown, data: Data = {}) {
  const rid = (data.requestId as string | undefined) ?? (await requestId());
  log('error', msg, { requestId: rid, ...data, error: errorInfo(e) });
  await Promise.all([storeError(msg, e, rid, data).catch(() => {}), sendToSentry(msg, e, { ...data, requestId: rid }).catch(() => {})]);
}

/** Masks emails and long digit runs (phones, account numbers) so stored errors carry no personal data. */
export const scrub = (s: string) => s.replace(/[^\s@"'<>()]+@[^\s@"'<>()]+/g, '[email]').replace(/\d{6,}/g, '[number]');

/** error_logs row (migration 0018): message key, masked error, route, request id and user id only. */
async function storeError(msg: string, e: unknown, rid: string | undefined, data: Data) {
  const { appDb } = await import('./db');
  let userId = typeof data.userId === 'string' ? data.userId : null;
  if (!userId) userId = await import('./session').then((m) => m.getSession()).then((s) => s?.user.id ?? null, () => null);
  const err = errorInfo(e) as { name?: string; message: string };
  await appDb()`INSERT INTO error_logs (source, error, route, request_id, user_id)
    VALUES (${msg.slice(0, 80)}, ${scrub(`${err.name ?? 'Error'}: ${err.message}`).slice(0, 500)},
            ${typeof data.route === 'string' ? data.route.slice(0, 200) : null}, ${rid?.slice(0, 100) ?? null}, ${userId})`;
}

/** DSN https://<key>@<host>/<projectId> → POST https://<host>/api/<projectId>/envelope/ */
export function sentryTarget(dsn: string | undefined) {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const project = u.pathname.replace(/^\/+/, '');
    if (!u.username || !project) return null;
    return { url: `${u.protocol}//${u.host}/api/${project}/envelope/`, key: u.username, dsn };
  } catch { return null; }
}

async function sendToSentry(msg: string, e: unknown, data: Data) {
  const t = sentryTarget(process.env.SENTRY_DSN);
  if (!t) return;
  const id = randomUUID().replace(/-/g, '');
  const err = errorInfo(e);
  const event = {
    event_id: id, timestamp: Date.now() / 1000, platform: 'node', level: 'error', logger: 'erp',
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV, message: msg,
    exception: { values: [{ type: (err as { name?: string }).name ?? 'Error', value: err.message }] },
    extra: { ...data, stack: (err as { stack?: string }).stack },
    tags: data.requestId ? { request_id: String(data.requestId) } : undefined,
  };
  const body = [JSON.stringify({ event_id: id, sent_at: new Date().toISOString(), dsn: t.dsn }),
    JSON.stringify({ type: 'event' }), JSON.stringify(event)].join('\n');
  await fetch(t.url, {
    method: 'POST', body, signal: AbortSignal.timeout(2000),
    headers: { 'Content-Type': 'application/x-sentry-envelope', 'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${t.key}, sentry_client=erp-log/1.0` },
  });
}
