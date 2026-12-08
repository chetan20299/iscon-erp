// Bill ↔ payment/note settlements, with "undo" for each one that is still active. Server component.
import Link from 'next/link';
import { reverseAllocationAction } from '@/app/actions/payments';
import { getT } from '@/lib/i18n/server';
import { DecisionForm } from './purchase-forms';
import { Badge, Card, fmtDateTime, inr2 } from './ui';

export type Settlement = { id: string; amount: string; created_at: Date; reason: string | null; reverses_id: string | null; reversed: boolean;
  doc_id: string; doc_no: string; doc_href: string; by: string | null };

export async function Settlements({ rows, back, canUndo, empty }: { rows: Settlement[]; back: string; canUndo: boolean; empty: string }) {
  if (!rows.length) return <Card><p className="text-muted">{empty}</p></Card>;
  const t = await getT();
  return (
    <Card className="p-0 sm:p-0">
      <ul className="divide-y divide-line">
        {rows.map((a) => {
          const undo = Number(a.amount) < 0;
          return (
            <li key={a.id} className="px-4 py-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <span className="min-w-[10rem] flex-1">
                  <Link href={a.doc_href} className="font-semibold underline decoration-brand-200 underline-offset-4">{a.doc_no}</Link>
                  <span className="block text-sm text-muted">{fmtDateTime(a.created_at, t.locale)}{a.by ? ` · ${a.by}` : ''}{a.reason ? ` · ${a.reason}` : ''}</span>
                </span>
                <span className="ml-auto shrink-0 text-right">
                  <span className={undo ? 'font-semibold text-red-700' : 'font-semibold text-brand-800'}>{undo ? '−' : ''}{inr2(Math.abs(Number(a.amount)))}</span>
                  <span className="block">{undo ? <Badge tone="gray">{t('orders.set.undone')}</Badge> : a.reversed ? <Badge tone="gray">{t('orders.set.undoneLater')}</Badge> : <Badge tone="green">{t('orders.set.settled')}</Badge>}</span>
                </span>
              </div>
              {canUndo && !undo && !a.reversed && (
                <details className="mt-2">
                  <summary className="inline-flex min-h-10 cursor-pointer items-center text-sm font-semibold text-red-700">{t('orders.set.wrongBill')}</summary>
                  <div className="mt-2"><DecisionForm action={reverseAllocationAction} hidden={{ allocationId: a.id, back }} field="op" notePlaceholder={t('orders.set.whyUndo')}
                    decisions={[{ value: 'undo', label: t('orders.set.undo'), variant: 'danger', confirm: t('orders.set.undoConfirm') }]} /></div>
                </details>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** SQL fragment helper is in the pages; this maps a row with payment/note columns to a Settlement. */
export function toSettlement(r: Record<string, unknown>): Settlement {
  const isPay = !!r.payment_id;
  return {
    id: String(r.id), amount: String(r.amount), created_at: r.created_at as Date, reason: (r.reason as string) ?? null, reverses_id: (r.reverses_id as string) ?? null,
    reversed: !!r.reversed, by: (r.by as string) ?? null,
    doc_id: String(r.doc_id), doc_no: String(r.doc_no), doc_href: String(r.doc_href ?? (isPay ? `/payments/${r.payment_id}` : `/payments/notes/${r.note_id}`)),
  };
}
