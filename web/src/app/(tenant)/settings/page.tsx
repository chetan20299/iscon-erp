import type { Metadata } from 'next';
import { saveBusinessProfileAction, saveLockDateAction, uploadLogoAction } from '@/app/actions/business';
import { savePurchaseSettingsAction } from '@/app/actions/purchasing';
import { ActionForm } from '@/components/action-form';
import { Alert, Card, LinkButton, PageHeader, SectionTitle, buttonClass } from '@/components/ui';
import { Documents } from '@/components/uploads';
import { hasFeature } from '@/lib/plans';
import { withTenant } from '@/lib/db';
import { listDocuments } from '@/lib/documents';
import { GST_MODES } from '@/lib/gst';
import { getT } from '@/lib/i18n/server';
import { STATES } from '@/lib/india';
import { purchaseSettings } from '@/lib/purchasing';
import { requireTenant } from '@/lib/session';
import { MfaSetting } from './mfa-setting';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('admin.set.metaTitle') };
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ export?: string; saved?: string }> }) {
  const ctx = await requireTenant('settings.manage');
  const { export: exp, saved } = await searchParams;
  const { s, t: biz, docs } = await withTenant(ctx, async (tx) => {
    const [t] = await tx`SELECT name, legal_name, gstin, address, city, state, pincode, contact_phone, contact_email, invoice_terms, logo_document_id,
                                to_char(lock_date, 'YYYY-MM-DD') AS lock_date
                         FROM tenants WHERE id = ${ctx.tenantId}`;
    return { s: await purchaseSettings(tx), t, docs: await listDocuments(tx, 'tenant', ctx.tenantId) };
  });
  const t = await getT();
  const values = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, String(v)]));
  const profile = Object.fromEntries(Object.entries(biz).map(([k, v]) => [k, v == null ? '' : String(v)]));
  return (
    <div className="w-full">
      <PageHeader title={t('admin.set.metaTitle')} icon="settings" subtitle={t('admin.set.subtitle')}
        action={hasFeature(ctx.subscription?.features, 'api_access') && <LinkButton href="/settings/api" variant="secondary" icon="monitor">{t('admin.set.pos')}</LinkButton>} />
      <SectionTitle>{t('admin.set.detailsTitle')}</SectionTitle>
      <ActionForm action={saveBusinessProfileAction} submitLabel={t('admin.set.saveDetails')} values={profile} sections={[
        { title: t('admin.set.business'), description: t('admin.set.businessDesc'), fields: [
          { name: 'name', label: t('admin.set.businessName'), required: true },
          { name: 'legal_name', label: t('admin.set.legalName'), hint: t('admin.set.legalHint') },
          { name: 'gstin', label: t('admin.set.gstin'), uppercase: true, placeholder: '24AAAAA0000A1Z5' },
          { name: 'contact_phone', label: t('admin.set.phone'), type: 'tel', inputMode: 'tel' },
          { name: 'contact_email', label: t('admin.set.email'), type: 'email', inputMode: 'email', required: true },
          { name: 'address', label: t('admin.set.address'), type: 'textarea', wide: true },
          { name: 'city', label: t('admin.set.city') },
          { name: 'state', label: t('admin.set.state'), type: 'select', options: [{ value: '', label: t('admin.set.chooseState') }, ...STATES.map((x) => ({ value: x, label: x }))] },
          { name: 'pincode', label: t('admin.set.pincode'), inputMode: 'numeric' },
          { name: 'invoice_terms', label: t('admin.set.terms'), type: 'textarea', wide: true,
            hint: t('admin.set.termsHint') },
        ] },
      ]} />
      <section className="mt-6">
        <SectionTitle>{t('admin.set.logo')}</SectionTitle>
        <Card>
          <div className="flex flex-wrap items-center gap-4">
            {biz.logo_document_id
              // eslint-disable-next-line @next/next/no-img-element -- private, same-origin file; next/image would need a loader
              ? <img src={`/api/v1/documents/${biz.logo_document_id}`} alt={t('admin.set.currentLogo')} className="h-20 w-auto max-w-[12rem] rounded-lg border border-line bg-white object-contain p-1" />
              : <p className="text-muted">{t('admin.set.noLogo')}</p>}
          </div>
          <div className="mt-4">
            <Documents action={uploadLogoAction} docs={docs.filter((d) => d.label === 'Business logo')} labels={['Business logo']} canUpload imageOnly />
          </div>
        </Card>
      </section>
      <div className="mt-6"><SectionTitle>{t('admin.set.rules')}</SectionTitle></div>
      <ActionForm action={savePurchaseSettingsAction} submitLabel={t('admin.set.saveSettings')} values={values} sections={[
        { title: t('admin.set.gstTitle'), description: t('admin.set.gstDesc'), fields: [
          { name: 'gst_price_mode', label: t('admin.set.gstMode'), type: 'select', required: true, wide: true,
            options: Object.entries(GST_MODES).map(([value, label]) => ({ value, label: t.dyn(`admin.gstMode.${value}`, label) })),
            hint: t('admin.set.gstHint') },
        ] },
        { title: t('admin.set.approvals'), description: t('admin.set.approvalsDesc'), fields: [
          { name: 'po_second_approval_above', label: t('admin.set.poSecond'), type: 'number', inputMode: 'decimal', min: 0, step: '0.01', required: true,
            hint: t('admin.set.poSecondHint') },
          { name: 'payment_approval_above', label: t('admin.set.payApproval'), type: 'number', inputMode: 'decimal', min: 0, step: '0.01', required: true,
            hint: t('admin.set.payApprovalHint') },
        ] },
        { title: t('admin.set.grn'), fields: [
          { name: 'over_receipt_percent', label: t('admin.set.overReceipt'), type: 'number', inputMode: 'decimal', min: 0, step: '0.01', required: true,
            hint: t('admin.set.overReceiptHint') },
        ] },
        { title: t('admin.set.franchise'), description: t('admin.set.franchiseDesc'), fields: [
          { name: 'franchise_markup_percent', label: t('admin.set.markup'), type: 'number', inputMode: 'decimal', min: 0, step: '0.01', required: true,
            hint: t('admin.set.markupHint') },
          { name: 'order_auto_approve_below', label: t('admin.set.autoApprove'), type: 'number', inputMode: 'decimal', min: 0, step: '0.01', required: true,
            hint: t('admin.set.autoApproveHint') },
        ] },
        { title: t('admin.set.reminders'), description: t('admin.set.remindersDesc'), fields: [
          { name: 'reminder_before_days', label: t('admin.set.remindBefore'), type: 'number', inputMode: 'numeric', min: 0, step: '1', required: true },
          { name: 'overdue_repeat_days', label: t('admin.set.overdueRepeat'), type: 'number', inputMode: 'numeric', min: 1, step: '1', required: true },
        ] },
      ]} />
      <div className="mt-6"><SectionTitle>{t('admin.set.lockTitle')}</SectionTitle></div>
      <ActionForm action={saveLockDateAction} submitLabel={t('admin.set.saveLock')} values={{ lock_date: biz.lock_date ?? '' }} sections={[
        { title: t('admin.set.lockDate'), description: t('admin.set.lockDesc'), fields: [
          { name: 'lock_date', label: t('admin.set.lockLabel'), type: 'date',
            hint: t('admin.set.lockHint') },
        ] },
      ]} />
      <MfaSetting ctx={ctx} saved={saved === 'mfa'} />
      <SectionTitle>{t('admin.set.download')}</SectionTitle>
      <Card>
        {exp === 'wait' && <div className="mb-3"><Alert tone="amber">{t('admin.set.exportWait')}</Alert></div>}
        {exp === 'owner' && <div className="mb-3"><Alert>{t('admin.set.exportOwner')}</Alert></div>}
        <p className="text-muted">{t('admin.set.exportBody')}</p>
        <form method="post" action="/settings/export" className="form-actions">
          <button type="submit" className={buttonClass('secondary', true)}>{t('admin.set.downloadZip')}</button>
        </form>
      </Card>
    </div>
  );
}
