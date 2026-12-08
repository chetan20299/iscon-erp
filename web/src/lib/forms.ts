// Shared server-action plumbing: one result shape, safe error handling, sticky form values.
import { unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import { DATE_LOCKED_MESSAGE, UserError, isDateLocked } from './errors';
import { getT, translateMessage } from './i18n/server';
import { logError } from './log';

export type FormState = {
  error?: string;
  ok?: string;
  fieldErrors?: Record<string, string[] | undefined>;
  values?: Record<string, string>;
  /** Extra data to show once, e.g. a temporary password. */
  data?: Record<string, string>;
} | undefined;

const SECRET = /password/i;

/** Form values to send back after a failed submit (React resets the form). Secrets are never echoed. */
export function stickyValues(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fd) if (typeof v === 'string' && !k.startsWith('$') && !SECRET.test(k)) out[k] = v;
  return out;
}

export function parseForm<T extends z.ZodType>(schema: T, fd: FormData):
  { ok: true; data: z.infer<T> } | { ok: false; state: FormState } {
  const r = schema.safeParse(Object.fromEntries(fd));
  if (r.success) return { ok: true, data: r.data };
  return {
    ok: false,
    state: { error: 'Please correct the highlighted fields.', fieldErrors: z.flattenError(r.error).fieldErrors as Record<string, string[]>, values: stickyValues(fd) },
  };
}

/**
 * Runs an action body. Expected problems (UserError) are shown as-is; anything else is logged
 * and the user is told clearly that nothing was saved (the transaction rolled back).
 */
export async function runAction(fd: FormData, body: () => Promise<FormState>): Promise<FormState> {
  return localize(await runBody(fd, body));
}

/** Messages are written in English; shown in the user's language when the dictionary has them (see i18n/server). */
async function localize(state: FormState): Promise<FormState> {
  if (!state || !(state.error || state.ok || state.fieldErrors)) return state;
  const t = await getT().catch(() => null); // no request scope (tests): keep English
  if (!t || t.locale === 'en') return state;
  const tr = (m: string) => translateMessage(t, m);
  return {
    ...state,
    error: state.error && tr(state.error),
    ok: state.ok && tr(state.ok),
    fieldErrors: state.fieldErrors && Object.fromEntries(Object.entries(state.fieldErrors).map(([k, v]) => [k, v?.map(tr)])),
  };
}

async function runBody(fd: FormData, body: () => Promise<FormState>): Promise<FormState> {
  try {
    return await body();
  } catch (e) {
    unstable_rethrow(e); // let redirect() through
    if (e instanceof UserError) return { error: e.message, values: stickyValues(fd) };
    if (isDateLocked(e)) return { error: DATE_LOCKED_MESSAGE, values: stickyValues(fd) };
    await logError('action_failed', e);
    return { error: 'Something went wrong. Nothing was saved. Please try again.', values: stickyValues(fd) };
  }
}

// Common field rules with simple messages.
export const req = (label: string, max = 120) =>
  z.string().trim().min(1, `${label} is required.`).max(max, `${label} is too long.`);
export const optional = (max = 200) => z.string().trim().max(max).optional().transform((v) => v || undefined);
export const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address.'));
export const phone = z.string().trim().transform((v) => v.replace(/[\s-]/g, ''))
  .refine((v) => v === '' || /^\+?[0-9]{10,15}$/.test(v), 'Enter a valid mobile number (10 digits).')
  .transform((v) => v || undefined);
export const uuid = z.uuid('Please choose an option.');
