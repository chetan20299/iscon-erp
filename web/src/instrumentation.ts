// Server errors Next.js catches while rendering pages and route handlers go through logError
// (JSON log line, error_logs table for /platform/errors, Sentry when configured).
import type { Instrumentation } from 'next';

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { logError } = await import('./lib/log');
  const rid = request.headers['x-request-id'];
  await logError('request_failed', err, { requestId: Array.isArray(rid) ? rid[0] : rid, route: context.routePath, kind: context.routeType });
};
