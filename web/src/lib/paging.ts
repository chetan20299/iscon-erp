// Server-side pagination: ?page=N, fixed page size. Queries add `count(*) OVER() AS total_count` and LIMIT/OFFSET.
export const PAGE_SIZE = 25;

export function paging(sp: { page?: string }, size = PAGE_SIZE) {
  const n = Number.parseInt(sp.page ?? '', 10);
  const page = Number.isFinite(n) && n > 0 ? Math.min(n, 100000) : 1;
  return { page, size, limit: size, offset: (page - 1) * size };
}

/** Total row count from the first row's window count (0 when the page is empty). */
export const totalOf = (rows: readonly { total_count?: unknown }[]) => Number(rows[0]?.total_count ?? 0);

/** Page numbers to show: first, last, and two around the current one, with null for a gap. */
export function pageList(page: number, pages: number): (number | null)[] {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  const out: (number | null)[] = [];
  let prev = 0;
  for (const p of [...keep].sort((a, b) => a - b)) {
    if (p - prev > 1) out.push(null);
    out.push(p);
    prev = p;
  }
  return out;
}

// ---------- Infinite lists (keyset / cursor) ----------
// The cursor is the id of the last row shown. Queries continue after it by comparing their sort key with that row's:
//   AND (${after}::uuid IS NULL OR (f.created_at, f.id) < (SELECT created_at, id FROM franchise_orders WHERE id = ${after}))
//   ORDER BY f.created_at DESC, f.id DESC LIMIT ${LIST_SIZE + 1}
// A foreign or unknown id finds no row under RLS, so the comparison is NULL and nothing leaks.
export const LIST_SIZE = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** The `after` cursor from search params (null when missing or malformed). */
export const afterOf = (sp: { after?: string }) => (isUuid(sp.after) ? sp.after : null);

/** Rows were fetched with LIMIT size + 1: keep `size`, and the next cursor is the last kept id when there was an extra row. */
export function keyset<T extends { id?: unknown }>(rows: readonly T[], size = LIST_SIZE): { rows: T[]; next: string | null } {
  const kept = rows.slice(0, size);
  return { rows: kept, next: rows.length > size ? String(kept[kept.length - 1].id) : null };
}

// ---------- Composite cursors ----------
// Lists whose rows have no single uuid (item + place, batch + place) use the row's sort tuple as the cursor:
// JSON, then base64url, set as the row id so keyset()/dedupe work unchanged. Decoding is strict (shape, length, format);
// anything else is null. Queries still look names up by id under RLS, so a foreign id just ends the list.
type Part = 'uuid' | 'num';
const PARTS: Record<Part, (v: unknown) => boolean> = {
  uuid: isUuid,
  num: (v) => typeof v === 'string' && /^-?\d{1,18}(\.\d{1,12})?$/.test(v),
};
export const encodeCursor = (parts: readonly string[]) => Buffer.from(JSON.stringify(parts)).toString('base64url');

/** The `after` cursor decoded against `shape` (null when missing or malformed). */
export function cursorOf(sp: { after?: string }, shape: readonly Part[]): string[] | null {
  const raw = sp.after;
  if (!raw || raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return Array.isArray(v) && v.length === shape.length && v.every((x, i) => PARTS[shape[i]](x)) ? v as string[] : null;
  } catch {
    return null;
  }
}

/** "1,234" in Indian grouping; counts at or above `cap` read "1,000+" (callers may cap expensive counts with LIMIT cap). */
export const countLabel = (n: number, cap = Infinity) => (n >= cap ? `${cap.toLocaleString('en-IN')}+` : n.toLocaleString('en-IN'));
