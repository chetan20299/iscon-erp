import type { Section } from '@/components/action-form';
import { STATES } from '@/lib/india';
import type { T } from '@/lib/i18n';
import { VENDOR_CATEGORIES } from '@/lib/labels';

/** `taxBank: false` leaves out the Tax & bank section (people who may not see bank details). */
export const vendorSections = (t: T, taxBank = true): Section[] => [
  { title: t('master.col.vendor'), fields: [
    { name: 'name', label: t('master.f.vendorName'), required: true, placeholder: t('master.v.namePh') },
    { name: 'businessName', label: t('master.f.businessName') },
    { name: 'category', label: t('master.f.category'), suggestions: VENDOR_CATEGORIES, placeholder: t('master.v.catPh') },
    { name: 'status', label: t('common.status'), type: 'select', options: [
      { value: 'active', label: t('master.status.active') }, { value: 'inactive', label: t('master.status.inactive') }, { value: 'blocked', label: t('master.v.blockedOpt') }] },
  ] },
  { title: t('master.col.contact'), fields: [
    { name: 'contactPerson', label: t('master.f.contactPerson') },
    { name: 'mobile', label: t('master.f.mobile'), type: 'tel', inputMode: 'tel' },
    { name: 'whatsapp', label: t('master.f.whatsapp'), type: 'tel', inputMode: 'tel', hint: t('master.v.whatsappHint') },
    { name: 'email', label: t('auth.email'), type: 'email', inputMode: 'email' },
    { name: 'address', label: t('master.f.address'), type: 'textarea', wide: true },
    { name: 'state', label: t('auth.state'), type: 'select', options: [{ value: '', label: t('master.chooseState') }, ...STATES.map((s) => ({ value: s, label: s }))] },
    { name: 'city', label: t('auth.city') },
    { name: 'pincode', label: t('master.f.pincode'), inputMode: 'numeric' },
  ] },
  ...(taxBank ? [{ title: t('master.v.taxBank'), description: t('master.v.taxBankDesc'), fields: [
    { name: 'gstin', label: 'GSTIN', uppercase: true, placeholder: '24ABCDE1234F1Z5' },
    { name: 'pan', label: 'PAN', uppercase: true },
    { name: 'bankName', label: t('master.f.bankName') },
    { name: 'bankAccountNo', label: t('master.f.accountNo'), inputMode: 'numeric' },
    { name: 'bankIfsc', label: 'IFSC', uppercase: true },
    { name: 'upiId', label: 'UPI ID', placeholder: 'name@okbank' },
  ] } satisfies Section] : []),
  { title: t('master.l.paymentTerms'), fields: [
    { name: 'paymentTermsDays', label: t('master.f.creditDays'), type: 'number', inputMode: 'numeric', min: 0, required: true, hint: t('master.v.creditDaysHint') },
    { name: 'creditLimit', label: t('master.f.creditLimitRs'), type: 'number', inputMode: 'decimal', min: 0 },
    { name: 'openingBalance', label: t('master.f.openingRs'), type: 'number', inputMode: 'decimal', step: 'any', hint: t('master.v.openingHint') },
    { name: 'openingBalanceDate', label: t('master.f.openingDate'), type: 'date' },
    { name: 'notes', label: t('common.notes'), type: 'textarea', wide: true },
  ] },
];

/** Shows only the last 4 digits of a bank account. */
export const maskAccount = (a: string | null) => (a ? `•••• ${a.slice(-4)}` : '—');
