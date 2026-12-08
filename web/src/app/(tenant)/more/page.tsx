import Link from 'next/link';
import { logoutAction } from '@/app/actions/auth';
import { Icon } from '@/components/icon';
import { PageHeader, buttonClass } from '@/components/ui';
import { CURRENT_PHASE, TENANT_NAV, visibleNav } from '@/lib/nav';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export default async function MorePage() {
  const ctx = await requireTenant();
  const t = await getT();
  return (
    <>
      <PageHeader title={t('shell.allModules')} icon="grid" subtitle={`${ctx.user.fullName} · ${ctx.role.name}`} />
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {visibleNav(TENANT_NAV, ctx.permissions).map((i) => (
          <li key={i.href}>
            {i.phase <= CURRENT_PHASE ? (
              <Link href={i.href} className="flex min-h-28 flex-col items-center justify-center gap-2.5 rounded-2xl border border-line bg-white p-3 text-center font-semibold text-brand-800 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift active:scale-95">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-700"><Icon name={i.icon} className="h-6 w-6" /></span><span className="min-w-0 [overflow-wrap:anywhere]">{t.dyn(`nav:${i.href}`, i.label)}</span>
              </Link>
            ) : (
              <div aria-disabled="true" className="flex min-h-28 flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-stone-300 bg-white/50 p-3 text-center font-semibold text-stone-400">
                <Icon name={i.icon} className="h-7 w-7" />{t.dyn(`nav:${i.href}`, i.label)}<span className="text-xs font-normal">{t('common.phase', { phase: i.phase })}</span>
              </div>
            )}
          </li>
        ))}
      </ul>
      <form action={logoutAction} className="mt-6"><button className={buttonClass('secondary', true)}><Icon name="logout" className="h-5 w-5" />{t('common.logOut')}</button></form>
    </>
  );
}
