// Area dictionaries, merged into the flat en/hi/gu dictionaries. One file per group of screens.
import admin from './admin';
import finance from './finance';
import master from './master';
import orders from './orders';
import platform from './platform';
import purchasing from './purchasing';
import sales from './sales';
import stock from './stock';

const all = [admin, finance, master, orders, platform, purchasing, sales, stock] as const;

const areas = {
  en: { ...admin.en, ...finance.en, ...master.en, ...orders.en, ...platform.en, ...purchasing.en, ...sales.en, ...stock.en },
  hi: { ...admin.hi, ...finance.hi, ...master.hi, ...orders.hi, ...platform.hi, ...purchasing.hi, ...sales.hi, ...stock.hi },
  gu: { ...admin.gu, ...finance.gu, ...master.gu, ...orders.gu, ...platform.gu, ...purchasing.gu, ...sales.gu, ...stock.gu },
};
export default areas;

/** For the duplicate-key test. */
export const AREAS = all;
