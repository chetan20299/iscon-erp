import { describe, expect, it } from 'vitest';
import { billState, computeTotals, fiscalYear, taxTypeFor } from '../src/lib/purchasing';

describe('purchasing maths', () => {
  it('splits GST into CGST+SGST within a state, IGST across states', () => {
    const l = [{ qty: 3, rate: 33.33, gstRate: 5 }, { qty: 1, rate: 100, gstRate: 18 }];
    const intra = computeTotals(l, 'intra', 50, -0.4);
    expect(intra.subtotal).toBe(199.99);
    expect(intra.tax).toBe(23);
    expect(intra.cgst + intra.sgst).toBe(23);
    expect(intra.igst).toBe(0);
    expect(intra.total).toBe(272.59);
    const inter = computeTotals(l, 'inter');
    expect([inter.cgst, inter.sgst, inter.igst]).toEqual([0, 0, 23]);
  });
  it('odd paise go to SGST so halves always add up', () => {
    const t = computeTotals([{ qty: 1, rate: 10.1, gstRate: 5 }], 'intra');
    expect(t.cgst + t.sgst).toBeCloseTo(t.tax, 10);
  });
  it('decides tax type from GSTIN or state name', () => {
    expect(taxTypeFor({ gstin: '24AAAAA0000A1Z5' }, { state: 'Gujarat' })).toBe('intra');
    expect(taxTypeFor({ gstin: '27AAAAA0000A1Z5' }, { state: 'Gujarat' })).toBe('inter');
    expect(taxTypeFor({ state: null }, { state: 'Gujarat' })).toBe('intra');
  });
  it('labels bills', () => {
    const today = new Date('2026-12-06');
    expect(billState('open', 100, 0, '2026-12-01', today)[0]).toBe('Paid');
    expect(billState('open', 100, 100, '2026-12-01', today)[0]).toBe('Overdue 5 days');
    expect(billState('open', 100, 100, '2026-12-06', today)[0]).toBe('Due today');
    expect(billState('open', 100, 40, '2026-12-20', today)[0]).toBe('Part paid');
    expect(billState('disputed', 100, 100, '2026-12-20', today)[0]).toBe('Disputed');
  });
  it('financial year starts in April', () => {
    expect(fiscalYear('2026-03-31')).toBe('2025-26');
    expect(fiscalYear('2026-04-01')).toBe('2026-27');
  });
});
