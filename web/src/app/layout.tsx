import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque, Figtree, Noto_Sans_Devanagari, Noto_Sans_Gujarati } from 'next/font/google';
import { connection } from 'next/server';
import { NetworkStatus, Toaster } from '@/components/client';
import { I18nProvider } from '@/lib/i18n/client';
import { DICTS, getLocale } from '@/lib/i18n/server';
import './globals.css';

// Self-hosted at build time by next/font: no request to Google from the user's phone.
const figtree = Figtree({ subsets: ['latin'], variable: '--font-figtree', display: 'swap' });
const bricolage = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-bricolage', display: 'swap', weight: ['600', '700', '800'] });
// Hindi / Gujarati text. Not preloaded: the browser fetches them (unicode-range) only when such text is on screen.
const deva = Noto_Sans_Devanagari({ subsets: ['devanagari'], variable: '--font-deva', display: 'swap', weight: ['400', '600', '700'], preload: false });
const guj = Noto_Sans_Gujarati({ subsets: ['gujarati'], variable: '--font-guj', display: 'swap', weight: ['400', '600', '700'], preload: false });

export const metadata: Metadata = {
  title: { default: 'Iscon ERP', template: '%s · Iscon ERP' },
  description: 'Stock, purchase, franchise ordering and accounts for Iscon Panipuri and its franchise outlets.',
  applicationName: 'Iscon ERP',
  appleWebApp: { capable: true, title: 'Iscon ERP', statusBarStyle: 'black-translucent' },
  icons: { icon: '/brand/iscon-icon.svg', apple: '/icons/180' },
};

export const viewport: Viewport = {
  themeColor: '#0e3b2c',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Render every page per request: the CSP nonce from proxy.ts is new each time and static HTML would lack it.
  await connection();
  const locale = await getLocale();
  return (
    <html lang={locale} className={`${figtree.variable} ${bricolage.variable} ${deva.variable} ${guj.variable}`}>
      <body className="antialiased">
        <I18nProvider locale={locale} dict={DICTS[locale]}>
          <NetworkStatus />
          <Toaster />
          {children}
        </I18nProvider>
      </body>
    </html>
  );
}
