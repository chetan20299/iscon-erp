'use server';
// Phase 7 risk: run checks now, move alerts through open → investigating → resolved / dismissed, investigation notes
// and files, rule thresholds. Every action: risk permission + fraud_detection plan feature + Zod validation.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withTenant, type Tx } from '@/lib/db';
import { saveDocument } from '@/lib/documents';
import { UserError } from '@/lib/errors';
import { runAction, type FormState } from '@/lib/forms';
import { RISK_RULES, ensureRules, runRiskChecks } from '@/lib/risk';
import { istToday } from '@/lib/sales';
import { outletVisible } from '@/lib/scope';
import { requireTenant, type TenantContext } from '@/lib/session';

const note = (max = 1000) => z.string().trim().max(max, 'The note is too long.');
function parse<T extends z.ZodType>(schema: T, fd: FormData): z.infer<T> {
  const r = schema.safeParse(Object.fromEntries(fd));
  if (!r.success) throw new UserError(r.error.issues[0]?.message ?? 'Please check the form.');
  return r.data;
}
const gate = () => requireTenant('risk.investigate', 'fraud_detection');
function refresh() {
  revalidatePath('/risk', 'layout');
  revalidatePath('/dashboard');
}
/** Area managers only handle alerts for outlets in their scope; alerts without an outlet are Head Office wide. */
async function alertFor(tx: Tx, ctx: TenantContext, id: string) {
  const [a] = await tx<{ id: string; status: string; outlet_id: string | null; title: string; investigation_id: string | null }[]>`
    SELECT id, status, outlet_id, title, investigation_id FROM risk_alerts WHERE id = ${id} FOR UPDATE`;
  if (!a || (a.outlet_id && !(await outletVisible(tx, ctx, a.outlet_id)))) throw new UserError('Alert not found.');
  return a;
}
async function investigationFor(tx: Tx, ctx: TenantContext, id: string) {
  const [v] = await tx<{ id: string; status: string; outlet_id: string | null }[]>`SELECT id, status, outlet_id FROM investigations WHERE id = ${id} FOR UPDATE`;
  if (!v || (v.outlet_id && !(await outletVisible(tx, ctx, v.outlet_id)))) throw new UserError('Investigation not found.');
  return v;
}

/** "Run checks now": same code as the daily cron; running it twice creates nothing new. */
export async function runRiskChecksAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate();
    const r = await withTenant(ctx, (tx) => runRiskChecks(tx, istToday()));
    refresh();
    redirect(`/risk?ran=${r.created}`);
  });
}

export async function alertDecisionAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate();
    const h = parse(z.object({ id: z.uuid(), decision: z.enum(['investigate', 'resolve', 'dismiss']), note: note() }), fd);
    const dest = await withTenant(ctx, async (tx) => {
      const a = await alertFor(tx, ctx, h.id);
      if (h.decision === 'investigate') {
        if (a.status !== 'open') throw new UserError('Only an open alert can be investigated.');
        const [{ n }] = await tx<{ n: string }[]>`SELECT next_number('investigation', 'INV-', 5) AS n`;
        const [v] = await tx<{ id: string }[]>`INSERT INTO investigations (tenant_id, number, title, outlet_id, opened_by)
          VALUES (${ctx.tenantId}, ${n}, ${a.title.slice(0, 160)}, ${a.outlet_id}, ${ctx.userId}) RETURNING id`;
        if (h.note) await tx`INSERT INTO investigation_notes (tenant_id, investigation_id, note, created_by) VALUES (${ctx.tenantId}, ${v.id}, ${h.note}, ${ctx.userId})`;
        await tx`UPDATE risk_alerts SET status = 'investigating', investigation_id = ${v.id}, status_by = ${ctx.userId}, status_at = now() WHERE id = ${a.id}`;
        return `/risk/investigations/${v.id}`;
      }
      if (!h.note) throw new UserError(h.decision === 'resolve' ? 'Write what was found and done.' : 'Write why this alert is not a problem.');
      if (a.status !== 'open' && a.status !== 'investigating') throw new UserError('This alert is already closed.');
      await tx`UPDATE risk_alerts SET status = ${h.decision === 'resolve' ? 'resolved' : 'dismissed'}, status_note = ${h.note},
               status_by = ${ctx.userId}, status_at = now() WHERE id = ${a.id}`;
      if (a.investigation_id) {
        await tx`INSERT INTO investigation_notes (tenant_id, investigation_id, note, created_by)
                 VALUES (${ctx.tenantId}, ${a.investigation_id}, ${`Alert ${h.decision === 'resolve' ? 'resolved' : 'dismissed'}: ${h.note}`.slice(0, 2000)}, ${ctx.userId})`;
      }
      return `/risk/alerts/${a.id}`;
    });
    refresh();
    redirect(dest);
  });
}

export async function addInvestigationNoteAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate();
    const h = parse(z.object({ id: z.uuid(), note: note(2000).min(1, 'Write the note.'), decision: z.enum(['note', 'close']) }), fd);
    await withTenant(ctx, async (tx) => {
      const v = await investigationFor(tx, ctx, h.id);
      if (v.status !== 'open') throw new UserError('This investigation is closed.');
      await tx`INSERT INTO investigation_notes (tenant_id, investigation_id, note, created_by) VALUES (${ctx.tenantId}, ${v.id}, ${h.note}, ${ctx.userId})`;
      if (h.decision === 'close') {
        await tx`UPDATE investigations SET status = 'closed', outcome = ${h.note.slice(0, 1000)}, closed_by = ${ctx.userId}, closed_at = now() WHERE id = ${v.id}`;
        // Alerts still under this investigation are resolved with the outcome.
        await tx`UPDATE risk_alerts SET status = 'resolved', status_note = ${h.note.slice(0, 1000)}, status_by = ${ctx.userId}, status_at = now()
                 WHERE investigation_id = ${v.id} AND status = 'investigating'`;
      }
    });
    refresh();
    return { ok: h.decision === 'close' ? 'Investigation closed.' : 'Note added.' };
  });
}

export async function uploadInvestigationFileAction(id: string, _: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate();
    const file = fd.get('file');
    if (!(file instanceof File)) throw new UserError('Please choose a file.');
    if (!z.uuid().safeParse(id).success) throw new UserError('Investigation not found.');
    await withTenant(ctx, async (tx) => {
      await investigationFor(tx, ctx, id);
      await saveDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, entityType: 'investigation', entityId: id, label: String(fd.get('label') ?? ''), file });
    });
    revalidatePath(`/risk/investigations/${id}`);
    return { ok: 'File uploaded.' };
  });
}

/** Rules page: one form with "<code>.enabled", "<code>.threshold", "<code>.severity" per rule. Head Office only. */
export async function saveRiskRulesAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate();
    if (ctx.scope.outletIds.length) throw new UserError('Only Head Office can change the rules.');
    const rules = RISK_RULES.map((r) => {
      const t = z.coerce.number().min(0).max(r.unit === '₹' ? 1e8 : 1000).safeParse(fd.get(`${r.code}.threshold`));
      if (!t.success) throw new UserError(`${r.label}: enter a number from 0 to ${r.unit === '₹' ? '10,00,00,000' : '1000'}.`);
      const s = z.enum(['low', 'medium', 'high']).safeParse(fd.get(`${r.code}.severity`));
      if (!s.success) throw new UserError(`${r.label}: choose how serious it is.`);
      return { code: r.code, threshold: t.data, severity: s.data, enabled: fd.get(`${r.code}.enabled`) === 'on' };
    });
    await withTenant(ctx, async (tx) => {
      await ensureRules(tx);
      for (const r of rules) {
        await tx`UPDATE risk_rules SET enabled = ${r.enabled}, threshold = ${r.threshold}, severity = ${r.severity}, updated_by = ${ctx.userId}, updated_at = now()
                 WHERE code = ${r.code} AND (enabled, threshold, severity) IS DISTINCT FROM (${r.enabled}, ${r.threshold}::numeric, ${r.severity})`;
      }
    });
    refresh();
    return { ok: 'Rules saved. They apply from the next check.' };
  });
}
