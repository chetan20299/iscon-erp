import { afterAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { afterOf, countLabel, cursorOf, encodeCursor, isUuid, keyset, LIST_SIZE, pageList, paging, totalOf } from '../src/lib/paging';
import { closeAll, demoIds, owner } from './helpers';


describe('paging', () => {
  it('parses page safely', () => {
    expect(paging({}).page).toBe(1);
    expect(paging({ page: '-3' }).page).toBe(1);
    expect(paging({ page: 'abc' }).page).toBe(1);
    expect(paging({ page: '3' })).toMatchObject({ page: 3, offset: 50, limit: 25 });
  });
  it('lists pages with gaps', () => {
    expect(pageList(1, 1)).toEqual([1]);
    expect(pageList(1, 3)).toEqual([1, 2, 3]);
    expect(pageList(6, 12)).toEqual([1, null, 5, 6, 7, null, 12]);
    expect(pageList(12, 12)).toEqual([1, null, 11, 12]);
  });
  it('reads total', () => {
    expect(totalOf([])).toBe(0);
    expect(totalOf([{ total_count: '42' }])).toBe(42);
  });
});

describe('cursor (keyset) paging', () => {
  afterAll(closeAll);
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  it('accepts only real uuids as the cursor', () => {
    expect(LIST_SIZE).toBe(10);
    expect(afterOf({ after: id(1) })).toBe(id(1));
    expect(afterOf({})).toBeNull();
    expect(afterOf({ after: '-'.repeat(36) })).toBeNull(); // 36 chars but not a uuid: must not reach Postgres
    expect(afterOf({ after: "x' OR 1=1 --" })).toBeNull();
    expect(isUuid('0'.repeat(36))).toBe(false);
  });
  it('keeps one page and gives the next cursor only when an extra row came back', () => {
    const rows = Array.from({ length: 11 }, (_, i) => ({ id: id(i) }));
    expect(keyset(rows)).toEqual({ rows: rows.slice(0, 10), next: id(9) });
    expect(keyset(rows.slice(0, 10))).toEqual({ rows: rows.slice(0, 10), next: null });
    expect(keyset([])).toEqual({ rows: [], next: null });
    expect(keyset(rows.slice(0, 4), 3).next).toBe(id(2));
  });
  it('formats counts with an optional cap', () => {
    expect(countLabel(134)).toBe('134');
    expect(countLabel(123456)).toBe('1,23,456');
    expect(countLabel(1000, 1000)).toBe('1,000+');
  });

  // The same keyset predicate the list pages use, walked against real data.
  const page = (tx: Tx, after: string | null, size: number) => tx`
    SELECT count(*) OVER () AS total_count, p.id FROM products p
    WHERE (${after}::uuid IS NULL OR (p.name, p.id) > (SELECT x.name, x.id FROM products x WHERE x.id = ${after}))
    ORDER BY p.name, p.id LIMIT ${size + 1}`;

  it('walks every row once, in order, and a foreign cursor returns nothing', async () => {
    const ids = await demoIds();
    const [foreign] = await owner`SELECT id FROM products WHERE tenant_id = ${ids.chai.tenantId} LIMIT 1`;
    await withTenant(ids.iscon, async (tx) => {
      const all = (await tx`SELECT id FROM products ORDER BY name, id`).map((r) => r.id as string);
      expect(all.length).toBeGreaterThan(3);
      const seen: string[] = [];
      let after: string | null = null;
      let total = 0;
      for (let i = 0; i < 100; i++) {
        const raw = await page(tx, after, 3);
        if (!after) total = totalOf(raw);
        const k = keyset(raw, 3);
        seen.push(...k.rows.map((r) => r.id as string));
        if (!k.next) break;
        after = k.next;
      }
      expect(seen).toEqual(all);
      expect(total).toBe(all.length);
      if (foreign) expect(await page(tx, foreign.id, 3)).toHaveLength(0); // RLS hides the cursor row: no leak, no error
    });
  });

  // Composite cursors (stock low / expiry tabs): base64url JSON of the sort tuple, decoded strictly.
  it('round-trips a composite cursor and refuses anything malformed', () => {
    const c = encodeCursor(['0.5', id(1), id(2)]);
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(cursorOf({ after: c }, ['num', 'uuid', 'uuid'])).toEqual(['0.5', id(1), id(2)]);
    expect(cursorOf({}, ['uuid'])).toBeNull();
    expect(cursorOf({ after: c }, ['uuid', 'uuid'])).toBeNull(); // wrong length
    expect(cursorOf({ after: c }, ['uuid', 'num', 'uuid'])).toBeNull(); // wrong types
    expect(cursorOf({ after: encodeCursor(["1' OR 1=1", id(1), id(2)]) }, ['num', 'uuid', 'uuid'])).toBeNull();
    expect(cursorOf({ after: encodeCursor(['1e9', id(1), id(2)]) }, ['num', 'uuid', 'uuid'])).toBeNull();
    expect(cursorOf({ after: Buffer.from('{"a":1}').toString('base64url') }, ['uuid'])).toBeNull(); // not an array
    expect(cursorOf({ after: 'not+base64/' }, ['uuid'])).toBeNull();
    expect(cursorOf({ after: 'x'.repeat(600) }, ['uuid'])).toBeNull();
    expect(cursorOf({ after: id(1) }, ['uuid'])).toBeNull(); // a bare uuid is not a composite cursor
  });

  // The stock expiry tab's pattern: a [id, id] cursor whose sort values are looked up under RLS.
  const pairs = (tx: Tx, c: string[] | null, size: number) => tx<{ pid: string; uid: string }[]>`
    SELECT count(*) OVER () AS total_count, p.id AS pid, u.id AS uid FROM products p JOIN units u ON u.id = p.stock_unit_id
    WHERE (${c === null} OR (p.name, p.id, u.id) > (SELECT x.name, x.id, ${c?.[1] ?? null}::uuid FROM products x WHERE x.id = ${c?.[0] ?? null}::uuid))
    ORDER BY p.name, p.id, u.id LIMIT ${size + 1}`;

  it('walks a composite-key list once, in order, and a foreign cursor returns nothing', async () => {
    const ids = await demoIds();
    const [foreign] = await owner`SELECT p.id, p.stock_unit_id FROM products p WHERE tenant_id = ${ids.chai.tenantId} LIMIT 1`;
    await withTenant(ids.iscon, async (tx) => {
      const all = (await pairs(tx, null, 100000)).map((r) => `${r.pid}/${r.uid}`);
      const seen: string[] = [];
      let after: string | undefined;
      for (let i = 0; i < 100; i++) {
        const raw = (await pairs(tx, cursorOf({ after }, ['uuid', 'uuid']), 3)).map((r) => ({ ...r, id: encodeCursor([r.pid, r.uid]) }));
        const k = keyset(raw, 3);
        seen.push(...k.rows.map((r) => `${r.pid}/${r.uid}`));
        if (!k.next) break;
        after = k.next;
      }
      expect(seen).toEqual(all);
      if (foreign) expect(await pairs(tx, [foreign.id, foreign.stock_unit_id], 3)).toHaveLength(0);
    });
  });
});
