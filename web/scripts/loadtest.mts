// Small load test with plain fetch: N workers loop over a mix of requests for a fixed time, then print
// p50 / p95 / p99 latency, throughput and error rate per scenario. LOCALHOST ONLY (refuses other hosts).
//
//   node scripts/loadtest.mts --url http://localhost:3000 [--duration 30] [--concurrency 10]
//        [--mix health=2,login=1,pos=1] [--email owner@iscon.local --password Demo@12345]
//        [--pos-key isk_… --outlet BOPAL --sku PANIPURI6] [--pos-new-bills]
//
// Scenarios
//   health  GET /api/v1/health
//   login   the real login form, posted the way a browser without JavaScript does (Server Action form fields
//           read from GET /login). Login is rate limited to 60 a minute per network, so a "limited" count is expected
//           above that: it is reported separately and not counted as an error.
//   pos     POST /api/v1/sales with a business API key. By default every call repeats ONE bill number, which
//           tests the duplicate-safe path and records a single sale. --pos-new-bills records a new sale per call:
//           use only on a throwaway database. The key's limit is 120 calls a minute.
// Run against a production build (next build && next start), not next dev, for meaningful numbers.

type Outcome = 'ok' | 'limited' | 'error';
const arg = (name: string, def?: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };

const base = new URL(arg('url', 'http://localhost:3000')!);
if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
  console.error(`Refusing to load-test ${base.host}: localhost only.`);
  process.exit(2);
}
const duration = Number(arg('duration', '30')) * 1000;
const concurrency = Number(arg('concurrency', '10'));
const posKey = arg('pos-key');
const mix = Object.fromEntries((arg('mix', posKey ? 'health=2,login=1,pos=1' : 'health=2,login=1')!).split(',').map((p) => {
  const [k, w] = p.split('='); return [k, Number(w ?? 1)];
})) as Record<string, number>;
if (mix.pos && !posKey) throw new Error('--mix includes pos: give --pos-key, --outlet and --sku');
const email = arg('email', 'owner@iscon.local')!, password = arg('password', 'Demo@12345')!;
const url = (p: string) => new URL(p, base).toString();

// ---------- login form: hidden Server Action fields from the rendered page ----------
async function loginFields(): Promise<[string, string][]> {
  const html = await (await fetch(url('/login'))).text();
  const form = html.split('<form').find((f) => f.includes('name="email"')) ?? '';
  const fields: [string, string][] = [];
  for (const m of form.matchAll(/<input([^>]*)>/g)) {
    const attr = (a: string) => new RegExp(`${a}="([^"]*)"`).exec(m[1])?.[1];
    const name = attr('name');
    if (name?.startsWith('$ACTION')) fields.push([name, (attr('value') ?? '').replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')]);
  }
  if (!fields.length) throw new Error('Could not find the login form on /login');
  return fields;
}

let actionFields: [string, string][] = [];
const runs: Record<string, () => Promise<Outcome>> = {
  async health() {
    const r = await fetch(url('/api/v1/health'));
    await r.arrayBuffer();
    return r.ok ? 'ok' : 'error';
  },
  async login() {
    const fd = new FormData();
    for (const [k, v] of actionFields) fd.append(k, v);
    fd.append('email', email); fd.append('password', password);
    const r = await fetch(url('/login'), { method: 'POST', body: fd, redirect: 'manual', headers: { Origin: base.origin } }); // Server Actions check Origin
    const body = await r.text();
    if (r.status === 303 || r.status === 307 || (r.status === 200 && r.headers.get('set-cookie')?.includes('erp_session'))) return 'ok';
    if (/Too many/.test(body) || r.status === 429) return 'limited';
    return 'error';
  },
  async pos() {
    const bill = process.argv.includes('--pos-new-bills') ? `LT-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` : 'LOADTEST-1';
    const r = await fetch(url('/api/v1/sales'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${posKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ outlet: arg('outlet'), date: new Date().toISOString().slice(0, 10), bill, items: [{ sku: arg('sku'), qty: 1 }], payments: { cash: 40 } }),
    });
    await r.arrayBuffer();
    return r.status === 429 ? 'limited' : r.ok ? 'ok' : 'error';
  },
};

const stats: Record<string, { ms: number[]; ok: number; limited: number; error: number }> = {};
const bag = Object.entries(mix).flatMap(([k, w]) => Array(w).fill(k) as string[]);
for (const k of bag) { if (!runs[k]) throw new Error(`Unknown scenario ${k}`); stats[k] ??= { ms: [], ok: 0, limited: 0, error: 0 }; }

if (mix.login) actionFields = await loginFields();
const end = Date.now() + duration;
console.log(`load test: ${base.origin}, ${concurrency} workers, ${duration / 1000} s, mix ${JSON.stringify(mix)}`);
await Promise.all(Array.from({ length: concurrency }, async (_, w) => {
  for (let i = w; Date.now() < end; i++) {
    const k = bag[i % bag.length];
    const t = performance.now();
    let o: Outcome;
    try { o = await runs[k](); } catch { o = 'error'; }
    stats[k].ms.push(performance.now() - t);
    stats[k][o]++;
  }
}));

const pct = (a: number[], q: number) => a[Math.max(0, Math.ceil(q * a.length) - 1)] ?? NaN;
const rows = Object.entries(stats).map(([k, s]) => {
  const a = s.ms.sort((x, y) => x - y), n = a.length;
  return { scenario: k, requests: n, 'req/s': +(n / (duration / 1000)).toFixed(1), p50: +pct(a, 0.5).toFixed(0), p95: +pct(a, 0.95).toFixed(0),
    p99: +pct(a, 0.99).toFixed(0), limited: s.limited, errors: s.error, 'error %': n ? +((100 * s.error) / n).toFixed(2) : 0 };
});
console.table(rows);
const total = rows.reduce((a, r) => a + r.requests, 0), errs = rows.reduce((a, r) => a + r.errors, 0);
console.log(`total ${total} requests, error rate ${total ? ((100 * errs) / total).toFixed(2) : 0}% (latency in ms)`);
process.exit(errs ? 1 : 0);
