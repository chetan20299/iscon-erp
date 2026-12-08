import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { recordExpenseAction } from '@/app/actions/expenses';
import { ExpenseForm } from '@/components/expense-forms';
import { BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { EXPENSE_METHODS, expenseLocations, expenseSettings } from '@/lib/expenses';
import { opts } from '@/lib/labels';
import { getT } from '@/lib/i18n/server';
import { istToday } from '@/lib/sales';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.exp.add') };
}

export default async function NewExpensePage() {
  const ctx = await requireTenant('expenses.record', 'expenses');
  const t = await getT();
  const d = await withTenant(ctx, async (tx) => ({
    locations: (await expenseLocations(tx, ctx)).map((l) => ({ value: l.key, label: l.name })),
    categories: (await tx<{ id: string; name: string }[]>`SELECT id, name FROM expense_categories WHERE status = 'active' ORDER BY sort_order, name`).map((c) => ({ value: c.id, label: c.name })),
    settings: await expenseSettings(tx),
  }));
  return (
    <div className="mx-auto w-full max-w-5xl">
      <PageHeader back={<BackLink href="/expenses">{t('finance.exp.title')}</BackLink>} title={t('finance.exp.add')} icon="receipt" subtitle={t('finance.exp.newSubtitle')} />
      {!d.locations.length ? <EmptyState icon="store" title={t('finance.exp.noPlace')}>{t('finance.exp.noPlaceBody')}</EmptyState>
        : <ExpenseForm action={recordExpenseAction} idemKey={randomUUID()} locations={d.locations} categories={d.categories} methods={opts(EXPENSE_METHODS, t, 'orders.method')}
            today={istToday()} autoApproveBelow={d.settings.autoApproveBelow} />}
    </div>
  );
}
