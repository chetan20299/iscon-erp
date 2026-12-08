import { describe, expect, it } from 'vitest';
import { AREAS } from '../src/lib/i18n/areas';
import { en } from '../src/lib/i18n/en';
import { gu } from '../src/lib/i18n/gu';
import { hi } from '../src/lib/i18n/hi';
import { dateLocale, fill, makeT } from '../src/lib/i18n';

const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('i18n dictionaries', () => {
  for (const [name, dict] of [['hi', hi], ['gu', gu]] as const) {
    it(`${name} has every en key, no extra keys, no empty values`, () => {
      expect(Object.keys(dict).sort()).toEqual(Object.keys(en).sort());
      for (const [k, v] of Object.entries(dict)) expect(v.trim(), k).not.toBe('');
    });
    it(`${name} placeholders match en`, () => {
      for (const [k, v] of Object.entries(en)) expect(vars(dict[k as keyof typeof en]), k).toEqual(vars(v));
    });
  }
  it('en has no empty values', () => {
    for (const [k, v] of Object.entries(en)) expect(v.trim(), k).not.toBe('');
  });
  it('area files do not reuse each other\'s keys', () => {
    const seen = new Map<string, number>();
    AREAS.forEach((a, i) => Object.keys(a.en).forEach((k) => {
      expect(seen.has(k), `${k} in areas ${seen.get(k)} and ${i}`).toBe(false);
      seen.set(k, i);
    }));
  });
});

describe('i18n helpers', () => {
  it('fills placeholders, numbers in en-IN digits', () => {
    expect(fill('{n} of {total}', { n: 3, total: 123456 })).toBe('3 of 1,23,456');
    expect(fill('Hi {name}', {})).toBe('Hi {name}');
  });
  it('t falls back to the key, dyn to the fallback', () => {
    const t = makeT('hi', hi);
    expect(t('common.save')).toBe(hi['common.save']);
    expect(t.dyn('nav:/nope', 'Nope')).toBe('Nope');
    expect(t.dyn('nav:/stock', 'Stock')).toBe(hi['nav:/stock']);
  });
  it('dates: month names translated, Latin digits', () => {
    const d = new Date('2026-03-05T06:00:00Z');
    const f = (l: 'hi' | 'gu') => new Intl.DateTimeFormat(dateLocale(l), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(d);
    expect(f('hi')).toMatch(/^5 मार्च,? 2026$/);
    expect(f('gu')).toMatch(/^5 માર્ચ,? 2026$/);
  });
});
