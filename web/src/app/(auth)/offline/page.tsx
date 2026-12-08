import { getT } from '@/lib/i18n/server';

export default async function OfflinePage() {
  const t = await getT();
  return (
    <div className="rounded-2xl border border-line bg-white p-5">
      <h1 className="text-2xl font-bold">{t('auth.noInternet')}</h1>
      <p className="mt-2 text-muted">{t('auth.offlineBody')}</p>
    </div>
  );
}
