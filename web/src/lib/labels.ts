// Display labels in simple English. Pass `t` for the user's language (keys master.*; English fallback).
import type { T } from './i18n';

export const PRODUCT_TYPES: Record<string, string> = {
  raw_material: 'Raw material', semi_finished: 'Semi-finished', finished: 'Finished product', packaging: 'Packaging',
  consumable: 'Consumable', cleaning: 'Cleaning material', equipment: 'Equipment', other: 'Other',
};
export const OUTLET_TYPES: Record<string, string> = {
  cart: 'Food cart', kiosk: 'Kiosk', store: 'Store', restaurant: 'Restaurant', cloud_kitchen: 'Cloud kitchen', other: 'Other',
};
export const VENDOR_CATEGORIES = ['Vegetables', 'Grocery & Spices', 'Bakery / Puri', 'Dairy', 'Packaging', 'Cleaning', 'Gas & Fuel', 'Equipment', 'Transport', 'Other'];
export const statusTone = (s: string) => (s === 'active' ? 'green' : s === 'blocked' || s === 'closed' ? 'red' : 'gray') as 'green' | 'red' | 'gray';
export const statusLabel = (s: string, t?: T) => {
  const en = s.charAt(0).toUpperCase() + s.slice(1);
  return t ? t.dyn(`master.status.${s}`, en) : en;
};
/** Options from a label map; with `t` and a key prefix (e.g. 'master.productType') the labels are translated. */
export const opts = (r: Record<string, string>, t?: T, prefix?: string) =>
  Object.entries(r).map(([value, label]) => ({ value, label: t && prefix ? t.dyn(`${prefix}.${value}`, label) : label }));
export const productTypeLabel = (v: string, t?: T) => (t ? t.dyn(`master.productType.${v}`, PRODUCT_TYPES[v] ?? v) : PRODUCT_TYPES[v] ?? v);
export const outletTypeLabel = (v: string, t?: T) => (t ? t.dyn(`master.outletType.${v}`, OUTLET_TYPES[v] ?? v) : OUTLET_TYPES[v] ?? v);
/** Vendor categories are stored as typed text; known ones are shown translated. */
export const vendorCategoryLabel = (v: string, t?: T) => (t ? t.dyn(`master.vendorCat.${v}`, v) : v);
