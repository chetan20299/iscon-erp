import type { Option, Section } from '@/components/action-form';
import type { Tx } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { STATES } from '@/lib/india';

export async function locationOptions(tx: Tx) {
  const brands = await tx<{ id: string; name: string }[]>`SELECT id, name FROM brands WHERE status = 'active' ORDER BY name`;
  const members = await tx<{ user_id: string; full_name: string; role: string; code: string | null }[]>`
    SELECT m.user_id, u.full_name, r.name AS role, r.code FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id
    WHERE m.status = 'active' ORDER BY u.full_name`;
  const warehouses = await tx<{ id: string; name: string; code: string }[]>`SELECT id, name, code FROM warehouses WHERE status = 'active' ORDER BY name`;
  return {
    brands: brands.map((b) => ({ value: b.id, label: b.name })),
    members: members.map((m) => ({ value: m.user_id, label: `${m.full_name} (${m.role})`, code: m.code })),
    warehouses: warehouses.map((w) => ({ value: w.id, label: `${w.name} (${w.code})` })),
  };
}

export function warehouseSections({ brands, members }: { brands: Option[]; members: Option[] }, t: T): Section[] {
  const stateOpts = [{ value: '', label: t('stock.wh.chooseState') }, ...STATES.map((s) => ({ value: s, label: s }))];
  return [
    { title: t('stock.wh.one'), fields: [
      { name: 'name', label: t('stock.wh.name'), required: true, placeholder: t('stock.wh.namePlaceholder') },
      { name: 'code', label: t('stock.wh.col.code'), uppercase: true, hint: t('stock.wh.codeHint') },
      ...(brands.length > 1 ? [{ name: 'brandId', label: t('stock.wh.servesBrand'), type: 'select' as const, options: [{ value: '', label: t('stock.wh.allBrands') }, ...brands] }] : []),
      { name: 'managerUserId', label: t('stock.wh.manager'), type: 'select', options: [{ value: '', label: t('stock.wh.notAssigned') }, ...members] },
      { name: 'phone', label: t('stock.wh.phone'), type: 'tel', inputMode: 'tel' },
      { name: 'status', label: t('common.status'), type: 'select', options: [{ value: 'active', label: t('common.active') }, { value: 'inactive', label: t('common.inactive') }] },
    ] },
    { title: t('stock.wh.address'), fields: [
      { name: 'address', label: t('stock.wh.address'), type: 'textarea', wide: true },
      { name: 'state', label: t('stock.wh.state'), type: 'select', options: stateOpts },
      { name: 'city', label: t('stock.wh.city') },
      { name: 'pincode', label: t('stock.wh.pincode'), inputMode: 'numeric' },
      { name: 'gstin', label: t('stock.wh.gstin'), uppercase: true },
    ] },
  ];
}
