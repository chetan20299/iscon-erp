// One A4 layout for every money document (tax invoice, receipt, voucher, order, bill record, note, sales receipt),
// laid out like an Indian GST document. Pure presentation: each /print route loads its data and passes it here.
import { rupeesInWords } from '@/lib/gst';

export type PrintBusiness = {
  name: string; legalName: string | null; gstin: string | null; address: string | null; city: string | null; state: string | null;
  pincode: string | null; phone: string | null; email: string | null; terms: string; logoId: string | null;
};
export type PrintParty = { title: string; name: string; lines: (string | null | undefined | false)[] };
export type PrintLine = { description: string; hsn?: string | null; qty: number; unit: string; rate: number; taxable: number; gstRate: number; tax: number };
export type PrintData = {
  title: string;
  /** e.g. "Original for recipient" */
  copy?: string;
  /** Big status mark: CANCELLED, PAID, NOT CONFIRMED … */
  stamp?: { text: string; tone: 'green' | 'red' | 'amber' };
  business: PrintBusiness;
  branch?: PrintParty;
  meta: [string, string | null | undefined][];
  party?: PrintParty;
  lines?: PrintLine[];
  /** Line rates include GST (the document's snapshot). Undefined = no items table. */
  pricesIncludeGst?: boolean;
  taxType?: 'intra' | 'inter';
  /** Other tables, e.g. invoices a payment settled. */
  table?: { title: string; head: string[]; rows: string[][] };
  totals: { rows: [string, number][]; grand: [string, number] };
  payment?: { status: string; rows: [string, number][] };
  notes?: (string | null | undefined | false)[];
  /** Voucher: also a line for the person receiving the money. */
  receiverSign?: string;
  /** Footer "computer generated" line. */
  footer?: string;
};

const money = (n: number) => new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const qtyFmt = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(n);
const clean = (xs: (string | null | undefined | false)[]) => xs.filter((x): x is string => !!x && !!String(x).trim());
const STAMP = { green: 'border-emerald-700 text-emerald-700', red: 'border-red-700 text-red-700', amber: 'border-amber-600 text-amber-700' };

export function businessLines(b: PrintBusiness) {
  return clean([b.address, [b.city, b.state, b.pincode].filter(Boolean).join(', '), b.gstin && `GSTIN: ${b.gstin}`,
    [b.phone && `Phone: ${b.phone}`, b.email && `Email: ${b.email}`].filter(Boolean).join(' · ')]);
}

function PartyBox({ p }: { p: PrintParty }) {
  return (
    <div className="min-w-0 flex-1 p-3">
      <p className="text-[0.7rem] font-bold uppercase tracking-wider text-stone-500">{p.title}</p>
      <p className="font-bold [overflow-wrap:anywhere]">{p.name}</p>
      {clean(p.lines).map((l, i) => <p key={i} className="text-[0.8rem] leading-snug [overflow-wrap:anywhere]">{l}</p>)}
    </div>
  );
}

export function PrintDoc({ d }: { d: PrintData }) {
  const b = d.business;
  const terms = clean(b.terms.split('\n'));
  const tax = d.lines?.reduce((s, l) => s + l.tax, 0) ?? 0;
  const taxable = d.lines?.reduce((s, l) => s + l.taxable, 0) ?? 0;
  return (
    <article className="print-sheet relative mx-auto w-full max-w-[210mm] bg-white p-4 text-[0.85rem] text-stone-900 shadow-lift sm:p-8 print:max-w-none print:p-0 print:shadow-none">
      {d.stamp && (
        <p aria-label={`Status: ${d.stamp.text}`} className={`pointer-events-none absolute right-6 top-28 rotate-[-12deg] rounded-lg border-4 px-3 py-1 font-display text-xl font-extrabold tracking-widest opacity-70 ${STAMP[d.stamp.tone]}`}>
          {d.stamp.text}
        </p>
      )}
      {/* Business + document title */}
      <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-stone-800 pb-3">
        <div className="flex min-w-[14rem] flex-1 items-start gap-3">
          {b.logoId && (
            // eslint-disable-next-line @next/next/no-img-element -- private same-origin file, printed as-is
            <img src={`/api/v1/documents/${b.logoId}`} alt={`${b.name} logo`} className="h-16 w-auto max-w-[8rem] shrink-0 object-contain" />
          )}
          <div className="min-w-0">
            <p className="font-display text-xl font-extrabold leading-tight [overflow-wrap:anywhere]">{b.legalName || b.name}</p>
            {b.legalName && b.legalName !== b.name && <p className="text-[0.8rem] text-stone-600">{b.name}</p>}
            {businessLines(b).map((l, i) => <p key={i} className="text-[0.8rem] leading-snug [overflow-wrap:anywhere]">{l}</p>)}
          </div>
        </div>
        <div className="text-right">
          <h1 className="font-display text-xl font-extrabold uppercase tracking-wide">{d.title}</h1>
          {d.copy && <p className="text-[0.75rem] text-stone-600">{d.copy}</p>}
        </div>
      </header>

      {/* Number / date / due + branch */}
      <section className="mt-3 flex flex-wrap border border-stone-400">
        <dl className="grid min-w-[14rem] flex-1 grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 p-3 text-[0.8rem]">
          {d.meta.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="contents"><dt className="text-stone-600">{k}</dt><dd className="font-semibold [overflow-wrap:anywhere]">{v}</dd></div>
          ))}
        </dl>
        {d.branch && <div className="flex min-w-[14rem] flex-1 border-t border-stone-400 sm:border-l sm:border-t-0 print:border-l print:border-t-0"><PartyBox p={d.branch} /></div>}
      </section>
      {d.party && <section className="flex border-x border-b border-stone-400"><PartyBox p={d.party} /></section>}

      {/* Items */}
      {d.lines && (
        <section className="mt-3">
          <div className="scroll-x">
            <table className="w-full min-w-[40rem] border-collapse text-[0.78rem] print:min-w-0">
              <thead>
                <tr className="bg-stone-100 text-left">
                  {['#', 'Item', 'HSN', 'Qty', 'Unit', `Rate${d.pricesIncludeGst ? ' (incl. GST)' : ''}`, 'Taxable value', 'GST %', 'GST', 'Amount'].map((h, i) => (
                    <th key={h} className={`border border-stone-400 px-1.5 py-1 font-semibold ${i >= 3 && i !== 4 ? 'text-right' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l, i) => (
                  <tr key={i} className="align-top">
                    <td className="border border-stone-300 px-1.5 py-1">{i + 1}</td>
                    <td className="border border-stone-300 px-1.5 py-1 font-semibold">{l.description}</td>
                    <td className="border border-stone-300 px-1.5 py-1">{l.hsn ?? ''}</td>
                    <td className="border border-stone-300 px-1.5 py-1 text-right tabular-nums">{qtyFmt(l.qty)}</td>
                    <td className="border border-stone-300 px-1.5 py-1">{l.unit}</td>
                    <td className="border border-stone-300 px-1.5 py-1 text-right tabular-nums">{money(l.rate)}</td>
                    <td className="border border-stone-300 px-1.5 py-1 text-right tabular-nums">{money(l.taxable)}</td>
                    <td className="border border-stone-300 px-1.5 py-1 text-right tabular-nums">{l.gstRate}%</td>
                    <td className="border border-stone-300 px-1.5 py-1 text-right tabular-nums">{money(l.tax)}</td>
                    <td className="border border-stone-300 px-1.5 py-1 text-right font-semibold tabular-nums">{money(l.taxable + l.tax)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-stone-50 font-semibold">
                  <td colSpan={6} className="border border-stone-400 px-1.5 py-1 text-right">Total</td>
                  <td className="border border-stone-400 px-1.5 py-1 text-right tabular-nums">{money(taxable)}</td>
                  <td className="border border-stone-400 px-1.5 py-1" />
                  <td className="border border-stone-400 px-1.5 py-1 text-right tabular-nums">{money(tax)}</td>
                  <td className="border border-stone-400 px-1.5 py-1 text-right tabular-nums">{money(taxable + tax)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="mt-1 text-[0.75rem] text-stone-600">
            {d.pricesIncludeGst ? 'Prices include GST.' : 'Prices exclude GST; GST is added on top.'}
            {d.taxType && (d.taxType === 'inter' ? ' Supply to another state: IGST.' : ' Supply within the state: CGST + SGST.')}
          </p>
        </section>
      )}

      {d.table && d.table.rows.length > 0 && (
        <section className="mt-3">
          <p className="mb-1 text-[0.75rem] font-bold uppercase tracking-wider text-stone-500">{d.table.title}</p>
          <div className="scroll-x">
            <table className="w-full border-collapse text-[0.8rem]">
              <thead><tr className="bg-stone-100 text-left">{d.table.head.map((h, i) => <th key={h} className={`border border-stone-400 px-1.5 py-1 ${i === d.table!.head.length - 1 ? 'text-right' : ''}`}>{h}</th>)}</tr></thead>
              <tbody>{d.table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={`border border-stone-300 px-1.5 py-1 ${j === r.length - 1 ? 'text-right tabular-nums' : ''}`}>{c}</td>)}</tr>)}</tbody>
            </table>
          </div>
        </section>
      )}

      {/* Totals, amount in words, payment status */}
      <section className="mt-3 flex flex-wrap gap-4 break-inside-avoid">
        <div className="min-w-[14rem] flex-1 space-y-2">
          <div className="border border-stone-400 p-2">
            <p className="text-[0.7rem] font-bold uppercase tracking-wider text-stone-500">Amount in words</p>
            <p className="font-semibold">{rupeesInWords(d.totals.grand[1])}</p>
          </div>
          {d.payment && (
            <div className="border border-stone-400 p-2">
              <p className="text-[0.7rem] font-bold uppercase tracking-wider text-stone-500">Payment status</p>
              <p className="font-bold">{d.payment.status}</p>
              <dl className="mt-1 space-y-0.5 text-[0.8rem]">
                {d.payment.rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt>{k}</dt><dd className="tabular-nums">₹{money(v)}</dd></div>)}
              </dl>
            </div>
          )}
        </div>
        <dl className="w-full space-y-0.5 self-start border border-stone-400 p-2 text-[0.85rem] sm:w-72 print:w-72">
          {d.totals.rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt>{k}</dt><dd className="tabular-nums">{v < 0 ? '−' : ''}₹{money(Math.abs(v))}</dd></div>)}
          <div className="flex justify-between gap-3 border-t-2 border-stone-800 pt-1 font-display text-base font-extrabold">
            <dt>{d.totals.grand[0]}</dt><dd className="tabular-nums" data-testid="grand-total">₹{money(d.totals.grand[1])}</dd>
          </div>
        </dl>
      </section>

      {/* Notes, terms, signature */}
      <section className="mt-4 flex flex-wrap items-end justify-between gap-6 break-inside-avoid">
        <div className="min-w-[14rem] flex-1 text-[0.78rem]">
          {clean(d.notes ?? []).map((n, i) => <p key={i} className="[overflow-wrap:anywhere]">{n}</p>)}
          {terms.length > 0 && (
            <>
              <p className="mt-2 font-bold">Terms and conditions</p>
              <ol className="list-decimal pl-4">{terms.map((t, i) => <li key={i}>{t}</li>)}</ol>
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-8">
          {d.receiverSign && (
            <div className="w-44 text-center text-[0.8rem]"><div className="h-14" /><p className="border-t border-stone-500 pt-1">{d.receiverSign}</p></div>
          )}
          <div className="w-52 text-center text-[0.8rem]">
            <p className="font-semibold [overflow-wrap:anywhere]">For {b.legalName || b.name}</p>
            <div className="h-12" />
            <p className="border-t border-stone-500 pt-1">Authorised signatory</p>
          </div>
        </div>
      </section>
      <footer className="mt-4 border-t border-stone-300 pt-2 text-center text-[0.7rem] text-stone-500">
        {d.footer ?? 'This is a computer generated document.'}
      </footer>
    </article>
  );
}
