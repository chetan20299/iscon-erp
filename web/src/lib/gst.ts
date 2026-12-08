// GST price mode: whether the prices people enter already include GST. Pure functions, safe in the browser.
// One business setting decides it for every place prices turn into money (menu sales, franchise orders and
// invoices, purchase orders and bills). Each saved document keeps the mode it was calculated with
// (`prices_include_gst`), so changing the setting never changes an old document.
export type GstMode = 'standard' | 'inclusive' | 'exclusive';
export type PriceArea = 'sales' | 'franchise' | 'purchase';

export const GST_MODES: Record<GstMode, string> = {
  standard: 'Usual: menu prices include GST, purchase and franchise prices exclude GST',
  inclusive: 'Prices include GST (everywhere)',
  exclusive: 'Prices exclude GST — GST added on top (everywhere)',
};

/** "standard" keeps the usual Indian practice (and this app's original maths): shop prices include GST, business-to-business prices don't. */
export const pricesIncludeGst = (mode: GstMode, area: PriceArea) => mode === 'inclusive' || (mode === 'standard' && area === 'sales');

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Taxable value and GST of qty × rate, where the rate includes or excludes GST. taxable + tax is the line total. */
export function lineGst(qty: number, rate: number, gstRate: number, inclusive: boolean) {
  const amount = r2(qty * rate);
  if (!inclusive) return { taxable: amount, tax: r2(amount * gstRate / 100) };
  const taxable = r2(amount * 100 / (100 + gstRate));
  return { taxable, tax: r2(amount - taxable) };
}

/** Words for a rupee amount, Indian style (lakh, crore): "Rupees One Lakh Twenty Thousand and Fifty Paise Only". */
export function rupeesInWords(n: number) {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen',
    'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x: number) => (x < 20 ? ones[x] : `${tens[Math.floor(x / 10)]}${x % 10 ? ' ' + ones[x % 10] : ''}`);
  const three = (x: number) => [x >= 100 ? `${ones[Math.floor(x / 100)]} Hundred` : '', two(x % 100)].filter(Boolean).join(' ');
  const words = (x: number): string => {
    if (x === 0) return '';
    const crore = Math.floor(x / 1e7), lakh = Math.floor((x % 1e7) / 1e5), thousand = Math.floor((x % 1e5) / 1000), rest = x % 1000;
    return [crore ? `${words(crore)} Crore` : '', lakh ? `${two(lakh)} Lakh` : '', thousand ? `${two(thousand)} Thousand` : '', three(rest)].filter(Boolean).join(' ');
  };
  const total = Math.round(Math.abs(n) * 100);
  const rupees = Math.floor(total / 100), paise = total % 100;
  const r = rupees ? `Rupees ${words(rupees)}` : paise ? '' : 'Rupees Zero';
  return `${n < 0 ? 'Minus ' : ''}${[r, paise ? `${two(paise)} Paise` : ''].filter(Boolean).join(' and ')} Only`;
}
