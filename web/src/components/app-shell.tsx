'use client';
// Responsive shell.
//   phone (<768px)    : top bar with ☰ (opens the side panel as a drawer) + bottom navigation (4 key modules + More)
//   tablet (768-1023) : icon rail sidebar with short labels
//   desktop (1024px+) : full sidebar with labels
// Every size: fixed top bar; the profile icon opens the account menu (who you are, notifications, my account, log out).
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { logoutAction } from '@/app/actions/auth';
import { useT } from '@/lib/i18n/client';
import { CURRENT_PHASE, type NavItem } from '@/lib/nav';
import { LinkPending } from './client';
import { Icon } from './icon';
import { LogoMark, cx } from './ui';

const isActive = (path: string, href: string) =>
  path === href || (href !== '/platform' && href !== '/dashboard' && path.startsWith(href + '/'));
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
const count = (n: number) => (n > 99 ? '99+' : String(n));

/** Module list: the desktop sidebar (compact on tablets) and the phone drawer (always with labels). */
function NavList({ items, path, drawer }: { items: NavItem[]; path: string; drawer?: boolean }) {
  const t = useT();
  const row = drawer ? 'flex-row justify-start gap-3 px-3 text-[0.95rem]' : 'flex-col justify-center gap-1 px-2 text-xs lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:text-[0.95rem]';
  return (
    <ul className="space-y-1">
      {items.map((item) => {
        const active = isActive(path, item.href);
        return (
          <li key={item.href}>
            {item.phase <= CURRENT_PHASE ? (
              <Link href={item.href} aria-current={active ? 'page' : undefined}
                className={cx('group relative flex min-h-12 items-center rounded-xl py-2 font-semibold transition', row,
                  active ? 'bg-white/10 text-white' : 'text-white/70 hover:bg-white/5 hover:text-white')}>
                {active && <span aria-hidden="true" className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-saffron-500" />}
                <span className={cx('flex h-6 w-6 items-center justify-center', active && 'text-saffron-400')}><LinkPending><Icon name={item.icon} /></LinkPending></span>
                <span className={cx('min-w-0 [overflow-wrap:anywhere]', drawer ? '' : 'text-center lg:text-left')}>{t.dyn(`nav:${item.href}`, item.label)}</span>
              </Link>
            ) : (
              <span aria-disabled="true" title={t('common.comingInPhase', { phase: item.phase })} className={cx('flex min-h-12 items-center rounded-xl py-2 text-white/35', row)}>
                <Icon name={item.icon} />
                <span className={cx(drawer ? 'flex-1' : 'text-center lg:flex-1 lg:text-left')}>{t.dyn(`nav:${item.href}`, item.label)}</span>
                <span className={cx('rounded-full bg-white/10 px-2 text-xs', !drawer && 'hidden lg:inline')}>{t('common.soon')}</span>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Profile icon + dropdown with everything about the signed-in person. */
function AccountMenu({ userName, userRole, userEmail, business, unread }: { userName: string; userRole: string; userEmail?: string; business: string; unread?: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const item = 'flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left font-semibold text-brand-800 transition hover:bg-brand-50';
  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}
        aria-label={unread ? t('shell.accountMenuUnread', { name: userName, role: userRole, count: unread }) : t('shell.accountMenu', { name: userName, role: userRole })}
        className="flex items-center gap-2.5 rounded-full p-0.5 transition active:scale-95 md:py-1 md:pl-1 md:pr-3 md:hover:bg-brand-50">
        <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-saffron-500 text-sm font-bold text-brand-900">
          {initials(userName)}
          {!!unread && <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[0.7rem] font-bold text-white ring-2 ring-brand-900 md:ring-white">{count(unread)}</span>}
        </span>
        <span className="hidden min-w-0 text-left md:block">
          <span className="block max-w-44 truncate text-sm font-semibold leading-tight">{userName}</span>
          <span className="block max-w-44 truncate text-xs text-muted">{userRole}</span>
        </span>
        <Icon name="chevron" className={cx('hidden h-4 w-4 text-muted transition md:block', open ? '-rotate-90' : 'rotate-90')} />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-[calc(100%+0.5rem)] z-50 w-[min(19rem,calc(100vw-1.5rem))] animate-pop overflow-hidden rounded-2xl border border-line bg-white text-brand-900 shadow-lift">
          <div className="flex items-center gap-3 bg-brand-900 p-4 text-white">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-saffron-500 font-bold text-brand-900">{initials(userName)}</span>
            <div className="min-w-0">
              <p className="font-display font-bold leading-tight [overflow-wrap:anywhere]">{userName}</p>
              <p className="text-sm text-mint">{userRole}</p>
              {userEmail && <p className="truncate text-xs text-white/70">{userEmail}</p>}
              <p className="truncate text-xs text-white/60">{business}</p>
            </div>
          </div>
          <div className="space-y-0.5 p-2">
            {unread !== undefined && (
              <Link role="menuitem" href="/notifications" onClick={() => setOpen(false)} className={item}>
                <Icon name="bell" />{t('shell.notifications')}
                {unread > 0 && <span className="ml-auto rounded-full bg-red-600 px-2 text-xs font-bold leading-5 text-white">{count(unread)}</span>}
              </Link>
            )}
            <Link role="menuitem" href="/profile" onClick={() => setOpen(false)} className={item}><Icon name="user" />{t('shell.myAccount')}</Link>
          </div>
          <form action={logoutAction} className="border-t border-line p-2">
            <button role="menuitem" className={cx(item, 'text-red-700 hover:bg-red-50')}><Icon name="logout" />{t('common.logOut')}</button>
          </form>
        </div>
      )}
    </div>
  );
}

export function AppShell({ items, title, subtitle, userName, userRole, userEmail, moreHref, unread, children }: {
  items: NavItem[]; title: string; subtitle: string; userName: string; userRole: string; userEmail?: string; moreHref?: string; unread?: number; children: ReactNode;
}) {
  const t = useT();
  const path = usePathname();
  const mobileItems = items.filter((i) => i.mobile && i.phase <= CURRENT_PHASE).slice(0, moreHref ? 4 : 5);
  const bottom = [...mobileItems, ...(moreHref ? [{ href: moreHref, label: 'More', icon: 'grid' as const }] : [])];
  // The phone drawer remembers the page it was opened on, so going to another page closes it.
  const [drawerAt, setDrawerAt] = useState<string | null>(null);
  const drawer = drawerAt === path;
  useEffect(() => {
    if (!drawer) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawerAt(null); };
    document.addEventListener('keydown', esc);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', esc); document.body.style.overflow = ''; };
  }, [drawer]);

  return (
    <div className="min-h-dvh md:flex md:h-dvh md:overflow-hidden print:block print:h-auto print:overflow-visible">
      <aside className="print:!hidden sticky top-0 hidden h-dvh shrink-0 flex-col bg-brand-900 text-white md:flex md:w-24 lg:w-64">
        <div className="flex flex-col items-center gap-2 border-b border-white/10 px-3 py-4 lg:flex-row lg:gap-3 lg:px-5">
          <LogoMark className="h-11 w-11 shrink-0" />
          <div className="hidden min-w-0 lg:block">
            <p className="truncate font-display text-lg font-bold leading-tight">{title}</p>
            <p className="truncate text-sm text-mint/80">{subtitle}</p>
          </div>
        </div>
        <nav aria-label={t('shell.main')} className="scroll-dark flex-1 overflow-y-auto overscroll-contain px-2 py-3 lg:px-3"><NavList items={items} path={path} /></nav>
      </aside>

      {/* Laptop/tablet: sidebar and page scroll separately; the wheel only moves the part under the mouse. Phones keep normal page scroll. */}
      <div data-scroll-root className="min-w-0 flex-1 md:h-dvh md:overflow-y-auto md:overscroll-contain print:h-auto print:overflow-visible">
        <header className="print:hidden top-safe sticky top-0 z-30 bg-brand-900 text-white shadow-card md:border-b md:border-line md:bg-white/90 md:text-brand-900 md:shadow-none md:backdrop-blur">
          <div className="mx-auto flex h-15 max-w-[1800px] items-center justify-between gap-2 px-3 sm:px-5 md:h-16 lg:px-6">
            <div className="flex min-w-0 items-center gap-1.5">
              <button type="button" onClick={() => setDrawerAt(path)} aria-label={t('shell.openMenu')} aria-expanded={drawer} aria-controls="side-panel"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition hover:bg-white/10 active:scale-95 md:hidden">
                <Icon name="menu" className="h-6 w-6" />
              </button>
              <LogoMark className="h-9 w-9 shrink-0 md:hidden" />
              <div className="min-w-0 pl-1 md:pl-0">
                <p className="truncate font-display font-bold leading-tight md:text-lg">{title}</p>
                <p className="truncate text-xs text-mint/80 md:hidden">{subtitle}</p>
              </div>
            </div>
            <AccountMenu userName={userName} userRole={userRole} userEmail={userEmail} business={title} unread={unread} />
          </div>
        </header>
        <main className="pb-safe mx-auto max-w-[1800px] px-3 py-4 sm:px-5 md:pb-10 lg:px-6">{children}</main>
      </div>

      {drawer && (
        <div className="print:hidden fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label={t('shell.menu')} id="side-panel">
          <button type="button" aria-label={t('shell.closeMenu')} onClick={() => setDrawerAt(null)} className="absolute inset-0 animate-fade-in bg-brand-900/50 backdrop-blur-[2px]" />
          <div className="top-safe absolute inset-y-0 left-0 flex w-[min(18rem,85vw)] animate-slide-in-left flex-col bg-brand-900 text-white shadow-lift">
            <div className="flex items-center gap-3 border-b border-white/10 px-4 py-4">
              <LogoMark className="h-10 w-10 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-display font-bold leading-tight">{title}</p>
                <p className="truncate text-sm text-mint/80">{subtitle}</p>
              </div>
              <button type="button" onClick={() => setDrawerAt(null)} aria-label={t('shell.closeMenu')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-white/10"><Icon name="x" className="h-6 w-6" /></button>
            </div>
            <nav aria-label={t('shell.menu')} className="scroll-dark pb-safe flex-1 overflow-y-auto overscroll-contain p-3"><NavList items={items} path={path} drawer /></nav>
          </div>
        </div>
      )}

      <nav aria-label={t('shell.quick')} className="print:hidden bottom-safe fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 shadow-[0_-4px_20px_-8px_rgb(14_59_44/0.15)] backdrop-blur md:hidden">
        <ul className="flex">
          {bottom.map((item) => {
            const active = isActive(path, item.href);
            return (
              <li key={item.href} className="min-w-0 flex-1">
                <Link href={item.href} aria-current={active ? 'page' : undefined}
                  className={cx('flex min-h-16 flex-col items-center justify-center gap-1 px-1 text-[0.72rem] font-semibold transition active:scale-95',
                    active ? 'text-brand-700' : 'text-stone-500')}>
                  <span className={cx('flex h-8 w-14 items-center justify-center rounded-full transition', active && 'bg-saffron-100 text-brand-800')}>
                    <LinkPending><Icon name={item.icon} className="h-6 w-6" /></LinkPending>
                  </span>
                  <span className="max-w-full truncate">{t.dyn(`nav:${item.href}`, item.label)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
