// Demo-mode UI: role picker on the login page, role switcher bar inside the app, SAMPLE preview block.
import { demoLoginAction } from '@/app/actions/demo';
import { DEMO_ACCOUNTS, type SamplePreview } from '@/lib/demo';
import { T } from '@/lib/i18n/client';
import { Badge, Card, cx } from './ui';

export function DemoPanel() {
  return (
    <Card>
      <div className="mb-1 flex items-center gap-2"><h2 className="text-xl font-bold"><T k="admin.demo.try" /></h2><Badge tone="amber">DEMO</Badge></div>
      <p className="mb-3 text-muted"><T k="admin.demo.tryBody" /></p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {DEMO_ACCOUNTS.map((a) => (
          <li key={a.email}>
            <form action={demoLoginAction}>
              <input type="hidden" name="email" value={a.email} />
              <button className="flex min-h-14 w-full flex-col items-start rounded-xl border border-line bg-white px-4 py-2 text-left hover:border-brand-300 hover:bg-brand-50 active:scale-[0.98] transition shadow-card">
                <span className="font-semibold">{a.role}</span><span className="text-sm text-muted">{a.who}</span>
              </button>
            </form>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function DemoBar({ current }: { current: string }) {
  return (
    <div className="print:hidden mb-4 rounded-2xl border border-saffron-200 bg-saffron-50 p-3 shadow-card">
      <p className="mb-2 text-sm font-semibold text-saffron-700"><T k="admin.demo.bar" /></p>
      <div className="scroll-x -mx-1 flex gap-2 px-1">
        {DEMO_ACCOUNTS.map((a) => (
          <form key={a.email} action={demoLoginAction} className="shrink-0">
            <input type="hidden" name="email" value={a.email} />
            <button aria-current={a.email === current ? 'true' : undefined}
              className={cx('min-h-10 whitespace-nowrap rounded-full px-3 text-sm font-semibold',
                a.email === current ? 'bg-saffron-600 text-white' : 'border border-saffron-200 bg-white text-saffron-700')}>
              {a.role}
            </button>
          </form>
        ))}
      </div>
    </div>
  );
}

const toneCls = { red: 'text-red-700', amber: 'text-saffron-600', green: 'text-green-700' } as const;

export function SampleBlock({ preview }: { preview: SamplePreview }) {
  return (
    <section aria-labelledby="sample" className="mb-8 rounded-2xl border-2 border-dashed border-saffron-400 bg-saffron-50/50 p-3 sm:p-4">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 id="sample" className="text-lg font-semibold"><T k="admin.demo.preview" /></h2><Badge tone="amber"><T k="admin.demo.sampleData" /></Badge>
      </div>
      <p className="mb-3 text-sm text-muted"><T k="admin.demo.sampleBody" /></p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {preview.tiles.map((t) => (
          <div key={t.label} className="rounded-2xl border border-line bg-white p-4">
            <p className="text-sm text-muted">{t.label}</p>
            <p className={cx('mt-1 text-2xl font-bold [overflow-wrap:anywhere]', t.tone && toneCls[t.tone])}>{t.value}</p>
            {t.hint && <p className="text-sm text-muted">{t.hint}</p>}
          </div>
        ))}
      </div>
      {preview.lists.map((l) => (
        <div key={l.title} className="mt-4">
          <h3 className="mb-2 font-semibold">{l.title} <span className="text-sm font-normal text-muted">· <T k="common.phase" v={{ phase: l.phase }} /></span></h3>
          <ul className="divide-y divide-line rounded-2xl border border-line bg-white">
            {l.rows.map((r) => (
              <li key={r.title} className="flex items-start justify-between gap-2 px-4 py-3">
                <div className="min-w-0"><p className="font-medium [overflow-wrap:anywhere]">{r.title}</p><p className="text-sm text-muted">{r.detail}</p></div>
                {r.tag && <Badge tone={r.tone ?? 'gray'}>{r.tag}</Badge>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
