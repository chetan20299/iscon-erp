import Image from 'next/image';
import { LanguagePicker } from '@/components/language-picker';
import { getT } from '@/lib/i18n/server';

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getT();
  return (
    <div className="relative flex min-h-dvh flex-col items-center overflow-hidden bg-brand-900 px-4 pb-10 sm:justify-center">
      {/* soft brand glow, purely decorative */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_45%_at_85%_10%,rgba(242,149,27,.30),transparent_70%),radial-gradient(55%_50%_at_0%_100%,rgba(155,211,180,.20),transparent_70%)]" />
      <div className="top-safe relative w-full max-w-md">
        <div className="mb-6 mt-8 flex flex-col items-center gap-2 sm:mt-0">
          <Image src="/brand/iscon-logo-horizontal-light.svg" alt="Iscon Panipuri" width={220} height={84} priority unoptimized className="h-16 w-auto sm:h-20" />
          <p className="text-sm font-semibold tracking-[0.25em] text-mint uppercase">{t('shell.franchiseErp')}</p>
        </div>
        <div className="animate-fade-up">{children}</div>
        <div className="mt-6"><LanguagePicker /></div>
      </div>
    </div>
  );
}
