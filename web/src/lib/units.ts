// Unit conversion. Stock is always kept in a product's stock unit.
export type Unit = { id: string; code: string; name: string; dimension: 'mass' | 'volume' | 'count' | 'pack'; factor_to_base: string | number };

/**
 * How many stock units are in one `unit`, when it can be worked out without product knowledge
 * (kg → g = 1000). Returns null when the product must say it (box → pcs).
 */
export function autoFactor(unit: Unit, stock: Unit): number | null {
  if (unit.id === stock.id) return 1;
  if (unit.dimension !== stock.dimension || unit.dimension === 'pack') return null;
  return Number(unit.factor_to_base) / Number(stock.factor_to_base);
}

export const toStockQty = (qty: number, factor: number) => qty * factor;

/** Trims float noise for display: 1000.00000001 → "1000". */
export const fmtQty = (n: number | string) => {
  const v = Number(n);
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));
};
