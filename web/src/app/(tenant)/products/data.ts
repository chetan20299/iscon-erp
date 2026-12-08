import type { Tx } from '@/lib/db';
import type { Unit } from '@/lib/units';

export async function productFormOptions(tx: Tx) {
  const units = await tx<Unit[]>`SELECT id, code, name, dimension, factor_to_base FROM units WHERE status = 'active' ORDER BY dimension, factor_to_base DESC, name`;
  const categories = await tx<{ id: string; name: string }[]>`SELECT id, name FROM product_categories WHERE status = 'active' ORDER BY name`;
  const brands = await tx<{ id: string; name: string }[]>`SELECT id, name FROM brands WHERE status = 'active' ORDER BY name`;
  return {
    units: units.map((u) => ({ ...u, factor_to_base: String(u.factor_to_base) })),
    categories: categories.map((c) => ({ value: c.id, label: c.name })),
    brands: brands.map((b) => ({ value: b.id, label: b.name })),
  };
}
