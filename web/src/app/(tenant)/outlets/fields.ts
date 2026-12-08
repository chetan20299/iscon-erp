import type { Option, Section } from '@/components/action-form';
import { STATES } from '@/lib/india';
import { makeT, type T } from '@/lib/i18n';
import { en } from '@/lib/i18n/en';
import { OUTLET_TYPES, opts } from '@/lib/labels';

/** `t` is optional so older callers keep English. */
export function outletSections({ brands, owners, warehouses }: { brands: Option[]; owners: Option[]; warehouses: Option[] }, t: T = makeT('en', en)): Section[] {
  return [
    { title: t('master.col.outlet'), fields: [
      { name: 'name', label: t('master.f.outletName'), required: true, placeholder: t('master.o.namePh') },
      { name: 'code', label: t('master.f.code'), uppercase: true, hint: t('master.o.codeHint') },
      ...(brands.length > 1 ? [{ name: 'brandId', label: t('master.f.brand'), type: 'select' as const, required: true, options: brands }] : []),
      { name: 'outletType', label: t('master.f.type'), type: 'select', options: opts(OUTLET_TYPES, t, 'master.outletType') },
      { name: 'ownership', label: t('master.f.runBy'), type: 'select', options: [{ value: 'franchise', label: t('master.o.franchise') }, { value: 'company', label: t('master.o.company') }] },
      { name: 'franchiseOwnerId', label: t('master.o.franchise'), type: 'select', showIf: { field: 'ownership', in: ['franchise'] },
        options: [{ value: '', label: owners.length ? t('master.o.notAssigned') : t('master.o.noOwners') }, ...owners] },
      { name: 'supplyWarehouseId', label: t('master.f.suppliedFrom'), type: 'select', options: [{ value: '', label: t('master.o.notSet') }, ...warehouses] },
      { name: 'openedOn', label: t('master.f.openedOn'), type: 'date' },
      { name: 'phone', label: t('master.f.phone'), type: 'tel', inputMode: 'tel' },
      { name: 'status', label: t('common.status'), type: 'select', options: [{ value: 'active', label: t('master.status.active') }, { value: 'inactive', label: t('master.o.inactiveOpt') }, { value: 'closed', label: t('master.status.closed') }] },
    ] },
    { title: t('master.o.location'), fields: [
      { name: 'address', label: t('master.f.address'), type: 'textarea', wide: true },
      { name: 'locality', label: t('master.f.locality'), placeholder: t('master.o.localityPh') },
      { name: 'city', label: t('auth.city') },
      { name: 'state', label: t('auth.state'), type: 'select', options: [{ value: '', label: t('master.chooseState') }, ...STATES.map((s) => ({ value: s, label: s }))] },
      { name: 'pincode', label: t('master.f.pincode'), inputMode: 'numeric' },
      { name: 'gstin', label: t('master.f.gstinFranchisee'), uppercase: true },
    ] },
    { title: t('master.o.credit'), description: t('master.o.creditDesc'), fields: [
      { name: 'paymentTermsDays', label: t('master.f.creditDaysDue'), type: 'number', inputMode: 'numeric', min: 0, required: true },
      { name: 'creditLimit', label: t('master.f.creditLimitShort'), type: 'number', inputMode: 'decimal', step: 'any', min: 0, hint: t('master.o.creditHint') },
    ] },
  ];
}
