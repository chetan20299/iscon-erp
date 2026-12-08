import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { Icon } from '@/components/icon';
import { buttonClass } from '@/components/ui';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('error.notFoundTitle') };
}

// Unknown URLs land here (outside the app shell); notFound() inside the app (bad or foreign ids) uses the
// (tenant) and platform copies, which re-export this so the menu stays visible.
export default async function NotFound() {
  const t = await getT();
  return (
    <div className="mx-auto flex min-h-[60dvh] max-w-md animate-fade-up flex-col items-center justify-center px-4 py-12 text-center">
      <Image src="/brand/iscon-icon.svg" alt="Iscon" width={56} height={56} unoptimized className="mb-4 h-14 w-14" />
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-saffron-50 text-saffron-600"><Icon name="search" className="h-8 w-8" /></span>
      <p className="mt-4 font-display text-5xl font-extrabold text-saffron-500">404</p>
      <h1 className="mt-1 font-display text-2xl font-bold text-brand-800">{t('error.notFoundTitle')}</h1>
      <p className="mt-2 text-muted [overflow-wrap:anywhere]">{t('error.notFoundBody')}</p>
      <Link href="/" className={`${buttonClass('primary')} mt-6`}><Icon name="home" className="h-5 w-5" />{t('common.goHome')}</Link>
    </div>
  );
}
