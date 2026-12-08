import type { Option, Section } from '@/components/action-form';
import { GST_RATES } from '@/lib/india';
import type { T } from '@/lib/i18n';
import { PRODUCT_TYPES, opts } from '@/lib/labels';
import type { Unit } from '@/lib/units';

export const productTabs = (t: T) => [
  { href: '/products', label: t('master.tab.products') },
  { href: '/products/categories', label: t('master.tab.categories') },
  { href: '/products/units', label: t('master.tab.units') },
];

export function productSections({ units, categories, brands }: { units: Unit[]; categories: Option[]; brands: Option[] }, t: T): Section[] {
  const unitOpts = [{ value: '', label: t('master.choose') }, ...units.map((u) => ({ value: u.id, label: `${u.name} (${u.code})` }))];
  return [
    { title: t('master.p.basic'), fields: [
      { name: 'name', label: t('master.f.productName'), required: true, wide: true, placeholder: t('master.p.namePh') },
      { name: 'productType', label: t('master.f.type'), type: 'select', required: true, options: [{ value: '', label: t('master.choose') }, ...opts(PRODUCT_TYPES, t, 'master.productType')] },
      { name: 'categoryId', label: t('master.f.category'), type: 'select', options: [{ value: '', label: t('master.noCategory') }, ...categories] },
      ...(brands.length > 1 ? [{ name: 'brandId', label: t('master.f.brand'), type: 'select' as const, required: true, options: brands }] : []),
      { name: 'sku', label: t('master.f.sku'), uppercase: true, hint: t('master.p.skuHint') },
      { name: 'barcode', label: t('master.f.barcode'), scan: true, inputMode: 'numeric' },
      { name: 'description', label: t('master.f.description'), type: 'textarea', wide: true },
    ] },
    { title: t('master.tab.units'), description: t('master.p.unitsDesc'), fields: [
      { name: 'stockUnitId', label: t('master.f.stockUnit'), type: 'select', required: true, options: unitOpts },
      { name: 'purchaseUnitId', label: t('master.f.purchaseUnit'), type: 'select', required: true, options: unitOpts },
      { name: 'purchaseFactor', label: t('master.f.purchaseConv'), type: 'factor', unitField: 'purchaseUnitId', stockField: 'stockUnitId', wide: true },
      { name: 'consumptionUnitId', label: t('master.f.usageUnit'), type: 'select', required: true, options: unitOpts },
      { name: 'consumptionFactor', label: t('master.f.usageConv'), type: 'factor', unitField: 'consumptionUnitId', stockField: 'stockUnitId', wide: true },
    ] },
    { title: t('master.p.priceTax'), fields: [
      { name: 'purchasePrice', label: t('master.f.purchasePriceLong'), type: 'number', inputMode: 'decimal', step: 'any', min: 0, required: true },
      { name: 'isSellable', label: t('master.f.isSellable'), type: 'checkbox' },
      { name: 'sellingPrice', label: t('master.f.sellingPriceLong'), type: 'number', inputMode: 'decimal', step: 'any', min: 0, showIf: { field: 'isSellable', in: ['true'] } },
      { name: 'gstRate', label: t('master.f.gstRate'), type: 'select', required: true, options: GST_RATES.map((r) => ({ value: r, label: `${r}%` })) },
      { name: 'hsnCode', label: t('master.f.hsn'), inputMode: 'numeric' },
      { name: 'isOrderable', label: t('master.f.isOrderable'), type: 'checkbox', wide: true },
      { name: 'franchisePrice', label: t('master.f.franchisePriceLong'), type: 'number', inputMode: 'decimal', step: 'any', min: 0,
        hint: t('master.p.franchiseHint'), showIf: { field: 'isOrderable', in: ['true'] } },
    ] },
    { title: t('master.p.levels'), description: t('master.p.levelsDesc'), fields: [
      { name: 'minStock', label: t('master.f.minStock'), type: 'number', inputMode: 'decimal', step: 'any', min: 0, required: true },
      { name: 'maxStock', label: t('master.f.maxStock'), type: 'number', inputMode: 'decimal', step: 'any', min: 0 },
      { name: 'reorderLevel', label: t('master.f.reorderWhen'), type: 'number', inputMode: 'decimal', step: 'any', min: 0, required: true },
      { name: 'reorderQty', label: t('master.f.reorderQtyField'), type: 'number', inputMode: 'decimal', step: 'any', min: 0 },
      { name: 'trackBatches', label: t('master.f.trackBatches'), type: 'checkbox' },
      { name: 'trackExpiry', label: t('master.f.trackExpiry'), type: 'checkbox' },
      { name: 'shelfLifeDays', label: t('master.f.shelfLifeDays'), type: 'number', inputMode: 'numeric', min: 1, showIf: { field: 'trackExpiry', in: ['true'] } },
      { name: 'status', label: t('common.status'), type: 'select', options: [{ value: 'active', label: t('master.status.active') }, { value: 'inactive', label: t('master.p.inactiveHidden') }] },
    ] },
  ];
}
