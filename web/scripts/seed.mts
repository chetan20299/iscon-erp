// Development seed data. Safe to re-run: skips anything that already exists.
// NOT for production. Passwords below are public.
import postgres from 'postgres';
import { hashPassword } from '../src/lib/password.ts';
import { registerTenant } from '../src/lib/tenants.ts';

const url = process.env.DATABASE_URL_OWNER;
if (!url) throw new Error('DATABASE_URL_OWNER is not set');
if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
const sql = postgres(url, { max: 1, onnotice: () => {} });

const DEMO_PASSWORD = 'Demo@12345';
const hash = await hashPassword(DEMO_PASSWORD);

await sql`
  INSERT INTO users (email, full_name, password_hash, is_platform_admin)
  VALUES ('admin@platform.local', 'Platform Admin', ${hash}, true)
  ON CONFLICT (email) DO NOTHING`;

async function tenant(name: string, brand: string, code: string, adminEmail: string, adminName: string,
                      staff: [string, string, string][], paidPlan?: string) {
  const [existing] = await sql`SELECT 1 FROM users WHERE email = ${adminEmail}`;
  if (existing) return console.log('exists:', name);
  await sql.begin(async (tx) => {
    const t = await registerTenant(tx, {
      tenantName: name, brandName: brand, brandCode: code, industry: 'food_cart', state: 'Gujarat', city: 'Ahmedabad',
      adminName, adminEmail, adminPasswordHash: hash,
    });
    for (const [email, fullName, roleCode] of staff) {
      const [u] = await tx`INSERT INTO users (email, full_name, password_hash) VALUES (${email}, ${fullName}, ${hash}) RETURNING id`;
      await tx`
        INSERT INTO memberships (tenant_id, user_id, role_id, created_by)
        SELECT ${t.tenantId}, ${u.id}, id, ${t.userId} FROM roles WHERE tenant_id = ${t.tenantId} AND code = ${roleCode}`;
    }
    if (paidPlan) {
      await tx`UPDATE subscriptions SET status = 'cancelled', cancelled_at = now() WHERE tenant_id = ${t.tenantId}`;
      await tx`
        INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, price, current_period_end)
        SELECT ${t.tenantId}, id, 'active', 'monthly', price_monthly, now() + interval '1 month'
        FROM subscription_plans WHERE code = ${paidPlan}`;
    }
  });
  console.log('created:', name);
}

await tenant('Iscon Foods Pvt Ltd', 'Iscon Panipuri', 'ISCON', 'owner@iscon.local', 'Rakesh Patel', [
  ['area@iscon.local', 'Meera Shah', 'area_manager'],
  ['warehouse@iscon.local', 'Jignesh Desai', 'warehouse_manager'],
  ['purchase@iscon.local', 'Kavita Joshi', 'purchase_manager'],
  ['accounts@iscon.local', 'Hitesh Mehta', 'accounts_manager'],
  ['franchise1@iscon.local', 'Suresh Parmar', 'franchise_owner'],
  ['franchise2@iscon.local', 'Neha Trivedi', 'franchise_owner'],
  ['outlet1@iscon.local', 'Amit Solanki', 'outlet_manager'],
  ['cart1@iscon.local', 'Ravi Chauhan', 'cart_operator'],
  ['cart2@iscon.local', 'Pooja Rathod', 'cart_operator'],
], 'professional');
// Second tenant, used to check that data never crosses tenants.
await tenant('Chai Point Demo', 'Demo Chai', 'CHAI', 'owner@chai.local', 'Farhan Khan', [
  ['cart@chai.local', 'Deepak Yadav', 'cart_operator'],
]);

// ---------- Phase 2 master data for Iscon (skipped if outlets already exist) ----------
const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
function gstin(stateCode: string, pan: string) {
  const base = `${stateCode}${pan}1Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = GST_CHARS.indexOf(base[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return base + GST_CHARS[(36 - (sum % 36)) % 36];
}

async function seedIscon() {
  const [t] = await sql<{ id: string }[]>`SELECT tenant_id AS id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local'`;
  const [done] = await sql`SELECT 1 FROM outlets WHERE tenant_id = ${t.id} LIMIT 1`;
  if (done) return console.log('exists: Iscon master data');
  await sql.begin(async (tx) => {
    await tx`SELECT set_config('app.tenant_id', ${t.id}, true)`;
    const uid = async (email: string) => (await tx<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`)[0].id;
    const owner = await uid('owner@iscon.local');
    await tx`SELECT set_config('app.user_id', ${owner}, true)`;
    const [brand] = await tx<{ id: string }[]>`SELECT id FROM brands WHERE tenant_id = ${t.id} LIMIT 1`;
    const units = Object.fromEntries((await tx<{ id: string; code: string; dimension: string; factor_to_base: string }[]>`
      SELECT id, code, dimension, factor_to_base FROM units WHERE tenant_id = ${t.id}`).map((u) => [u.code, u]));
    const num = async (key: string, prefix: string, w = 4) => (await tx<{ n: string }[]>`SELECT next_number(${key}, ${prefix}, ${w}) AS n`)[0].n;

    // Warehouses + bins
    const wh: string[] = [];
    for (const [name, city, pin, address, manager] of [
      ['Ahmedabad Central Kitchen', 'Ahmedabad', '382415', 'Plot 14, Odhav GIDC, Odhav', 'warehouse@iscon.local'],
      ['Gandhinagar Depot', 'Gandhinagar', '382010', 'Shed 3, Sector 25 GIDC', null],
      ['Vadodara Depot', 'Vadodara', '390010', '12 Makarpura GIDC', null],
    ] as const) {
      const [w] = await tx<{ id: string }[]>`INSERT INTO warehouses (tenant_id, code, name, address, state, city, pincode, phone, manager_user_id, created_by)
        VALUES (${t.id}, ${await num('warehouse', 'WH-', 2)}, ${name}, ${address}, 'Gujarat', ${city}, ${pin}, '9825012345',
                ${manager ? await uid(manager) : null}, ${owner}) RETURNING id`;
      wh.push(w.id);
      for (const [code, d] of [['A1', 'Dry store: grains & pulses'], ['A2', 'Dry store: masalas'], ['B1', 'Packaging'], ['COLD-1', 'Cold room: dairy & chutneys']]) {
        await tx`INSERT INTO warehouse_bins (tenant_id, warehouse_id, code, description) VALUES (${t.id}, ${w.id}, ${code}, ${d})`;
      }
    }

    // Outlets
    const f1 = await uid('franchise1@iscon.local'), f2 = await uid('franchise2@iscon.local');
    const out: string[] = [];
    for (const [name, type, locality, pin, ownerId, opened] of [
      ['CG Road Cart', 'cart', 'Navrangpura', '380009', f1, '2024-03-15'],
      ['Satellite Cart', 'cart', 'Satellite', '380015', f1, '2024-08-01'],
      ['Manek Chowk Cart', 'cart', 'Khadia', '380001', f1, '2025-01-20'],
      ['Vastrapur Lake Kiosk', 'kiosk', 'Vastrapur', '380054', f2, '2025-04-10'],
      ['Bopal Cart', 'cart', 'Bopal', '380058', f2, '2025-11-05'],
    ] as const) {
      const [o] = await tx<{ id: string }[]>`INSERT INTO outlets (tenant_id, brand_id, code, name, outlet_type, ownership, franchise_owner_id,
          supply_warehouse_id, locality, city, state, pincode, phone, opened_on, created_by)
        VALUES (${t.id}, ${brand.id}, ${await num('outlet', 'OUT-', 3)}, ${name}, ${type}, 'franchise', ${ownerId}, ${wh[0]},
                ${locality}, 'Ahmedabad', 'Gujarat', ${pin}, '9909012345', ${opened}, ${owner}) RETURNING id`;
      out.push(o.id);
    }

    // Who works where
    const scope = (email: string, outlets: string[], warehouses: string[]) => tx`
      UPDATE memberships SET outlet_ids = ${outlets}::uuid[], warehouse_ids = ${warehouses}::uuid[]
      WHERE tenant_id = ${t.id} AND user_id = (SELECT id FROM users WHERE email = ${email})`;
    await scope('area@iscon.local', out.slice(0, 3), []);
    await scope('warehouse@iscon.local', [], [wh[0]]);
    await scope('outlet1@iscon.local', [out[0]], []);
    await scope('cart1@iscon.local', [out[0]], []);
    await scope('cart2@iscon.local', [out[1]], []);

    // Categories
    const cat: Record<string, string> = {};
    for (const c of ['Vegetables', 'Grains & Pulses', 'Masalas', 'Ready Items', 'Dairy', 'Chutneys', 'Packaging', 'Menu']) {
      cat[c] = (await tx<{ id: string }[]>`INSERT INTO product_categories (tenant_id, brand_id, name) VALUES (${t.id}, ${brand.id}, ${c}) RETURNING id`)[0].id;
    }

    // Products: [name, type, category, stock, purchase, use, 1 purchase unit = ? stock (pack units only), price/purchase unit, gst, hsn, reorder, shelf days]
    type P = [string, string, string, string, string, string, number | null, number, number, string, number, number | null];
    const raw: P[] = [
      ['Puri (ready, packet of 100)', 'raw_material', 'Ready Items', 'packet', 'box', 'packet', 20, 600, 5, '1905', 30, 15],
      ['Potato', 'raw_material', 'Vegetables', 'kg', 'bag', 'g', 50, 1200, 0, '0701', 100, 30],
      ['Onion', 'raw_material', 'Vegetables', 'kg', 'bag', 'g', 40, 1000, 0, '0703', 40, 30],
      ['Mint leaves (pudina)', 'raw_material', 'Vegetables', 'kg', 'kg', 'g', null, 60, 0, '0709', 5, 3],
      ['Coriander', 'raw_material', 'Vegetables', 'kg', 'kg', 'g', null, 80, 0, '0709', 5, 3],
      ['Kala chana', 'raw_material', 'Grains & Pulses', 'kg', 'bag', 'g', 30, 2400, 0, '0713', 30, 180],
      ['White peas (ragda vatana)', 'raw_material', 'Grains & Pulses', 'kg', 'bag', 'g', 25, 2250, 0, '0713', 25, 180],
      ['Tamarind', 'raw_material', 'Masalas', 'kg', 'kg', 'g', null, 140, 0, '0813', 10, 180],
      ['Jaggery', 'raw_material', 'Masalas', 'kg', 'kg', 'g', null, 55, 0, '1701', 15, 180],
      ['Panipuri masala', 'raw_material', 'Masalas', 'kg', 'packet', 'g', 0.5, 220, 5, '0910', 5, 180],
      ['Chaat masala', 'raw_material', 'Masalas', 'kg', 'packet', 'g', 0.5, 180, 5, '0910', 5, 180],
      ['Black salt', 'raw_material', 'Masalas', 'kg', 'kg', 'g', null, 40, 5, '2501', 5, 365],
      ['Red chilli powder', 'raw_material', 'Masalas', 'kg', 'kg', 'g', null, 320, 5, '0904', 5, 180],
      ['Nylon sev', 'raw_material', 'Ready Items', 'kg', 'kg', 'g', null, 180, 12, '2106', 10, 45],
      ['Curd (dahi)', 'raw_material', 'Dairy', 'kg', 'kg', 'g', null, 70, 0, '0403', 10, 3],
      ['Sweet tamarind chutney', 'semi_finished', 'Chutneys', 'l', 'l', 'ml', null, 90, 12, '2103', 10, 7],
      ['Paper plates', 'packaging', 'Packaging', 'pcs', 'packet', 'pcs', 100, 85, 18, '4823', 1000, null],
      ['Paper bowls', 'packaging', 'Packaging', 'pcs', 'packet', 'pcs', 50, 75, 18, '4823', 500, null],
      ['Carry bags', 'packaging', 'Packaging', 'pcs', 'packet', 'pcs', 100, 60, 18, '3923', 500, null],
      ['Tissue napkins', 'packaging', 'Packaging', 'pcs', 'packet', 'pcs', 100, 35, 18, '4818', 1000, null],
    ];
    const prefix: Record<string, string> = { raw_material: 'RM-', semi_finished: 'SF-', finished: 'FG-', packaging: 'PK-' };
    const prod: Record<string, string> = {};
    const factorOf = (unit: string, stock: string, given: number | null) => {
      const u = units[unit], s = units[stock];
      if (u.dimension === s.dimension && u.dimension !== 'pack') return Number(u.factor_to_base) / Number(s.factor_to_base);
      return given;
    };
    for (const [name, type, c, su, pu, cu, f, price, gst, hsn, reorder, shelf] of raw) {
      const [p] = await tx<{ id: string }[]>`INSERT INTO products (tenant_id, brand_id, sku, name, product_type, category_id, stock_unit_id, purchase_unit_id,
          consumption_unit_id, purchase_price, gst_rate, hsn_code, min_stock, reorder_level, reorder_qty, track_batches, track_expiry, shelf_life_days, created_by)
        VALUES (${t.id}, ${brand.id}, ${await num('sku_' + type, prefix[type])}, ${name}, ${type}, ${cat[c]}, ${units[su].id}, ${units[pu].id},
                ${units[cu].id}, ${price}, ${gst}, ${hsn}, ${reorder / 2}, ${reorder}, ${reorder * 2}, ${shelf !== null && shelf <= 30}, ${shelf !== null && shelf <= 30}, ${shelf}, ${owner})
        RETURNING id`;
      prod[name] = p.id;
      for (const u of new Set([pu, cu])) {
        if (u === su) continue;
        await tx`INSERT INTO product_units (tenant_id, product_id, unit_id, factor) VALUES (${t.id}, ${p.id}, ${units[u].id}, ${factorOf(u, su, f)})`;
      }
    }
    for (const [name, price] of [['Panipuri (6 pcs)', 40], ['Jumbo panipuri (10 pcs)', 60], ['Dahi puri', 60], ['Sev puri', 60], ['Bhel puri', 50],
                                 ['Ragda pattice', 70], ['Masala puri', 60], ['Papdi chaat', 60], ['Dahi papdi chaat', 70], ['Sukha puri', 40]] as const) {
      await tx`INSERT INTO products (tenant_id, brand_id, sku, name, product_type, category_id, stock_unit_id, purchase_unit_id, consumption_unit_id,
          selling_price, gst_rate, hsn_code, is_sellable, is_orderable, created_by)
        VALUES (${t.id}, ${brand.id}, ${await num('sku_finished', 'FG-')}, ${name}, 'finished', ${cat['Menu']}, ${units.plate.id}, ${units.plate.id},
                ${units.plate.id}, ${price}, 5, '2106', true, false, ${owner})`;
    }

    // Vendors (valid Gujarat GSTINs) and their prices
    const ven: string[] = [];
    for (const [name, person, cat2, pan, address, city, pin, terms, opening] of [
      ['Shree Krishna Vegetables', 'Bharat Thakor', 'Vegetables', 'ABKFS1234K', 'Shop 42, APMC Market, Jamalpur', 'Ahmedabad', '380022', 0, 0],
      ['Ambica Masala Traders', 'Dinesh Agrawal', 'Grocery & Spices', 'AAPFA5678M', '18 Kalupur Kothi Pol', 'Ahmedabad', '380001', 15, 42000],
      ['Jay Bhavani Puri Udyog', 'Mahesh Prajapati', 'Bakery / Puri', 'AAJFJ4321B', 'Plot 7, Odhav Ring Road', 'Ahmedabad', '382415', 7, 12500],
      ['Gujarat Packaging Co.', 'Nilesh Shah', 'Packaging', 'AADCG7788Q', 'B-204 Naroda GIDC Phase 2', 'Ahmedabad', '382330', 30, 18600],
      ['Sardar Dairy Products', 'Kiran Patel', 'Dairy', 'AAQFS9090D', 'Station Road', 'Anand', '388001', 7, 0],
    ] as const) {
      const [v] = await tx<{ id: string }[]>`INSERT INTO vendors (tenant_id, code, name, business_name, contact_person, mobile, whatsapp, address, state, city,
          pincode, gstin, pan, bank_name, bank_account_no, bank_ifsc, category, payment_terms_days, opening_balance, opening_balance_date, created_by)
        VALUES (${t.id}, ${await num('vendor', 'VEN-')}, ${name}, ${name}, ${person}, '9898012345', '9898012345', ${address}, 'Gujarat', ${city},
                ${pin}, ${gstin('24', pan)}, ${pan}, 'Bank of Baroda', '20410100012345', 'BARB0AHMEDA', ${cat2}, ${terms}, ${opening}, '2026-04-01', ${owner})
        RETURNING id`;
      ven.push(v.id);
    }
    const vp = async (v: number, product: string, unit: string, price: number, preferred = false, lead = 1) => {
      const [r] = await tx<{ id: string }[]>`INSERT INTO vendor_products (tenant_id, vendor_id, product_id, unit_id, price, lead_time_days, is_preferred)
        VALUES (${t.id}, ${ven[v]}, ${prod[product]}, ${units[unit].id}, ${price}, ${lead}, ${preferred}) RETURNING id`;
      return r.id;
    };
    const potato = await vp(0, 'Potato', 'bag', 1150, true);
    await tx`UPDATE vendor_products SET price = 1200 WHERE id = ${potato}`; // shows a price-change arrow
    await vp(1, 'Potato', 'kg', 26, false, 2);
    await vp(0, 'Onion', 'bag', 1000, true); await vp(0, 'Mint leaves (pudina)', 'kg', 60, true); await vp(0, 'Coriander', 'kg', 80, true);
    for (const [n, u, price] of [['Kala chana', 'bag', 2400], ['White peas (ragda vatana)', 'bag', 2250], ['Tamarind', 'kg', 140], ['Jaggery', 'kg', 55],
      ['Panipuri masala', 'packet', 220], ['Chaat masala', 'packet', 180], ['Black salt', 'kg', 40], ['Red chilli powder', 'kg', 320]] as const) {
      await vp(1, n, u, price, true, 2);
    }
    await vp(1, 'Nylon sev', 'kg', 185, false, 2);
    await vp(2, 'Nylon sev', 'kg', 175, true); await vp(2, 'Puri (ready, packet of 100)', 'box', 600, true);
    for (const [n, price] of [['Paper plates', 85], ['Paper bowls', 75], ['Carry bags', 60], ['Tissue napkins', 35]] as const) await vp(3, n, 'packet', price, true, 3);
    await vp(4, 'Curd (dahi)', 'kg', 70, true);
  });
  console.log('created: Iscon master data (3 warehouses, 5 outlets, 5 vendors, 30 products)');
}
await seedIscon();

// ---------- Phase 3 stock for Iscon (skipped if any stock entry exists) ----------
async function seedStock() {
  const [t] = await sql<{ id: string }[]>`SELECT tenant_id AS id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local'`;
  const [done] = await sql`SELECT 1 FROM stock_movements WHERE tenant_id = ${t.id} LIMIT 1`;
  if (done) return console.log('exists: Iscon stock');
  await sql`UPDATE products SET track_batches = true WHERE tenant_id = ${t.id} AND track_expiry AND NOT track_batches`;
  const user = async (email: string) => (await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`)[0].id;
  const wm = await user('warehouse@iscon.local'), om = await user('outlet1@iscon.local'), owner = await user('owner@iscon.local');
  const [wh] = await sql<{ id: string }[]>`SELECT id FROM warehouses WHERE tenant_id = ${t.id} AND code = 'WH-01'`;
  const outlets = await sql<{ id: string; code: string }[]>`SELECT id, code FROM outlets WHERE tenant_id = ${t.id} ORDER BY code`;
  const prods = await sql<{ id: string; name: string; track_batches: boolean; reorder_level: string; purchase_price: string; factor: string | null; shelf_life_days: number | null }[]>`
    SELECT p.id, p.name, p.track_batches, p.reorder_level, p.purchase_price, pu.factor, p.shelf_life_days
    FROM products p LEFT JOIN product_units pu ON pu.product_id = p.id AND pu.unit_id = p.purchase_unit_id
    WHERE p.tenant_id = ${t.id} AND p.product_type <> 'finished' ORDER BY p.name`;
  const P = (name: string) => prods.find((p) => p.name.startsWith(name))!;
  const cost = (p: (typeof prods)[number]) => Number(p.purchase_price) / Number(p.factor ?? 1);
  let seq = 0;

  // One transaction per entry, like the app: stock_post() only accepts lines in the movement's own transaction.
  async function movement(userId: string, type: string, prefix: string, m: { from?: [string, string]; to?: [string, string]; reason?: string; notes?: string },
                          fn: (tx: postgres.TransactionSql, id: string, number: string) => Promise<void>) {
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${t.id}, true), set_config('app.user_id', ${userId}, true)`;
      const [{ n }] = await tx<{ n: string }[]>`SELECT next_number(${'mv_' + type}, ${prefix}, 5) AS n`;
      const [mv] = await tx<{ id: string }[]>`
        INSERT INTO stock_movements (tenant_id, number, movement_type, from_type, from_id, to_type, to_id, reason, notes, idempotency_key, created_by)
        VALUES (${t.id}, ${n}, ${type}, ${m.from?.[0] ?? null}, ${m.from?.[1] ?? null}, ${m.to?.[0] ?? null}, ${m.to?.[1] ?? null},
                ${m.reason ?? null}, ${m.notes ?? ''}, gen_random_uuid(), ${userId}) RETURNING id`;
      await fn(tx, mv.id, n);
    });
  }
  const batch = async (tx: postgres.TransactionSql, p: (typeof prods)[number], days: number) => {
    seq++;
    const [b] = await tx<{ id: string }[]>`INSERT INTO stock_batches (tenant_id, product_id, batch_no, expiry_date, mfg_date)
      VALUES (${t.id}, ${p.id}, ${'B' + String(seq).padStart(4, '0')}, current_date + ${days}::int, current_date - 1) RETURNING id`;
    return b.id;
  };
  const postIn = async (tx: postgres.TransactionSql, mv: string, loc: [string, string], p: (typeof prods)[number], qty: number, expiryDays?: number) => {
    const b = p.track_batches ? await batch(tx, p, expiryDays ?? p.shelf_life_days ?? 30) : null;
    await tx`SELECT * FROM stock_post(${mv}, ${p.id}, ${loc[0]}, ${loc[1]}, ${qty}::numeric, ${cost(p)}::numeric, ${b}::uuid)`;
  };
  const W: [string, string] = ['warehouse', wh.id];

  // Opening stock at the central kitchen: 3× reorder level, but a few items deliberately low; 2 batches about to expire.
  await movement(wm, 'opening', 'OPN-', { to: W, notes: 'Opening stock when we started using the app' }, async (tx, mv) => {
    for (const p of prods) {
      const low = ['Onion', 'Tissue napkins', 'Jaggery'].some((n) => p.name.startsWith(n));
      const qty = Math.max(1, Number(p.reorder_level) * (low ? 0.6 : 3));
      const soon = ['Curd', 'Mint'].some((n) => p.name.startsWith(n));
      await postIn(tx, mv, W, p, qty, soon ? 2 : undefined);
    }
  });
  // Outlets start with a small working stock.
  for (const o of outlets) {
    await movement(owner, 'opening', 'OPN-', { to: ['outlet', o.id], notes: 'Opening stock at the cart' }, async (tx, mv) => {
      for (const [name, qty] of [['Puri', 4], ['Potato', 10], ['Panipuri masala', 1], ['Sweet tamarind', 4], ['Paper plates', 300], ['Nylon sev', 2]] as const) {
        await postIn(tx, mv, ['outlet', o.id], P(name), qty);
      }
    });
  }
  // Transfer from the central kitchen to CG Road Cart (FEFO picks the oldest batches).
  await movement(wm, 'transfer', 'TRF-', { from: W, to: ['outlet', outlets[0].id], notes: 'Morning supply' }, async (tx, mv) => {
    for (const [name, qty] of [['Puri', 6], ['Potato', 15], ['Paper plates', 500], ['Kala chana', 5]] as const) {
      const taken = await tx<{ batch_id: string | null; qty: string; unit_cost: string }[]>`SELECT * FROM stock_post(${mv}, ${P(name).id}, 'warehouse', ${wh.id}, ${-qty}::numeric)`;
      for (const x of taken) await tx`SELECT * FROM stock_post(${mv}, ${P(name).id}, 'outlet', ${outlets[0].id}, ${-Number(x.qty)}::numeric, ${x.unit_cost}::numeric, ${x.batch_id}::uuid)`;
    }
  });
  // Wastage at Manek Chowk Cart.
  await movement(owner, 'wastage', 'WST-', { from: ['outlet', outlets[2].id], reason: 'Spoiled / gone bad', notes: 'Potatoes left out in heat' }, async (tx, mv) => {
    await tx`SELECT * FROM stock_post(${mv}, ${P('Potato').id}, 'outlet', ${outlets[2].id}, -2.5::numeric)`;
    await tx`SELECT * FROM stock_post(${mv}, ${P('Sweet tamarind').id}, 'outlet', ${outlets[2].id}, -0.75::numeric)`;
  });
  // Evening count at CG Road Cart: puri short, plates match.
  await movement(om, 'count', 'CNT-', { to: ['outlet', outlets[0].id], notes: 'Closing count' }, async (tx, mv) => {
    for (const [name, counted] of [['Puri', 9], ['Paper plates', 800], ['Potato', 24]] as const) {
      const p = P(name);
      const [b] = await tx<{ qty: string; avg_cost: string }[]>`SELECT qty, avg_cost FROM stock_balances WHERE product_id = ${p.id} AND location_type = 'outlet' AND location_id = ${outlets[0].id}`;
      await tx`INSERT INTO stock_count_lines (tenant_id, movement_id, product_id, expected_qty, counted_qty, unit_cost) VALUES (${t.id}, ${mv}, ${p.id}, ${b.qty}, ${counted}, ${b.avg_cost})`;
      const diff = counted - Number(b.qty);
      if (diff < 0) await tx`SELECT * FROM stock_post(${mv}, ${p.id}, 'outlet', ${outlets[0].id}, ${diff}::numeric)`;
      if (diff > 0) await postIn(tx, mv, ['outlet', outlets[0].id], p, diff);
    }
  });
  console.log('created: Iscon stock (opening at WH-01 and 5 outlets, 1 transfer, 1 wastage, 1 count)');
}
await seedStock();
// ---------- Phase 4 purchasing for Iscon (skipped if any purchase order exists) ----------
// Same rules as the app: totals from lines, GRN posts only accepted stock, settlements only through allocate_to_invoice().
async function seedPurchases() {
  const [t] = await sql<{ id: string }[]>`SELECT tenant_id AS id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local'`;
  // A second admin, so big orders can get two approvals from people other than the buyer.
  await sql.begin(async (tx) => {
    const [u] = await tx<{ id: string }[]>`INSERT INTO users (email, full_name, password_hash) VALUES ('ops@iscon.local', 'Ritu Desai', ${hash})
      ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`;
    await tx`INSERT INTO memberships (tenant_id, user_id, role_id) SELECT ${t.id}, ${u.id}, id FROM roles WHERE tenant_id = ${t.id} AND code = 'brand_admin'
      ON CONFLICT DO NOTHING`;
  });
  const [done] = await sql`SELECT 1 FROM purchase_orders WHERE tenant_id = ${t.id} LIMIT 1`;
  if (done) return console.log('exists: Iscon purchases');
  const user = async (email: string) => (await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`)[0].id;
  const owner = await user('owner@iscon.local'), wm = await user('warehouse@iscon.local'), pm = await user('purchase@iscon.local'), acc = await user('accounts@iscon.local');
  const [wh] = await sql<{ id: string }[]>`SELECT id FROM warehouses WHERE tenant_id = ${t.id} AND code = 'WH-01'`;
  const vendors = await sql<{ id: string; name: string; payment_terms_days: number }[]>`SELECT id, name, payment_terms_days FROM vendors WHERE tenant_id = ${t.id}`;
  const V = (name: string) => vendors.find((v) => v.name.startsWith(name))!;
  const prods = await sql<{ id: string; name: string; unit_id: string; factor: string | null; gst_rate: string; track_batches: boolean; shelf_life_days: number | null }[]>`
    SELECT p.id, p.name, p.purchase_unit_id AS unit_id, pu.factor, p.gst_rate, p.track_batches, p.shelf_life_days
    FROM products p LEFT JOIN product_units pu ON pu.product_id = p.id AND pu.unit_id = p.purchase_unit_id WHERE p.tenant_id = ${t.id}`;
  const P = (name: string) => prods.find((p) => p.name.startsWith(name))!;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toISOString().slice(0, 10); };
  // One transaction for the whole set (stock_post needs its movement opened in the same transaction); each step acts as its user.
  let outer!: postgres.TransactionSql;
  const as = async <T,>(userId: string, fn: (tx: postgres.TransactionSql) => Promise<T>) => {
    await outer`SELECT set_config('app.tenant_id', ${t.id}, true), set_config('app.user_id', ${userId}, true)`;
    return fn(outer);
  };
  const num = async (tx: postgres.TransactionSql, key: string, prefix: string) => (await tx<{ n: string }[]>`SELECT next_number(${key}, ${prefix}, 5) AS n`)[0].n;
  type L = [string, number, number]; // product, qty (purchase unit), rate
  const totals = (ls: L[]) => {
    const rows = ls.map(([n, q, r]) => { const taxable = r2(q * r); return { taxable, tax: r2(taxable * Number(P(n).gst_rate) / 100) }; });
    const subtotal = r2(rows.reduce((a, x) => a + x.taxable, 0)), tax = r2(rows.reduce((a, x) => a + x.tax, 0));
    return { rows, subtotal, tax, cgst: r2(tax / 2), sgst: r2(tax - r2(tax / 2)), total: r2(subtotal + tax) };
  };

  async function order(vendor: string, ls: L[], o: { request?: string; status: string; approvers: string[]; daysAgo: number; notes?: string }) {
    return as(pm, async (tx) => {
      const v = V(vendor), tt = totals(ls);
      const [po] = await tx<{ id: string; number: string }[]>`INSERT INTO purchase_orders (tenant_id, number, vendor_id, warehouse_id, request_id, status, order_date, expected_date,
          payment_terms_days, tax_type, subtotal, tax_total, total, approvals_needed, notes, idempotency_key, created_by, created_at)
        VALUES (${t.id}, ${await num(tx, 'purchase_order', 'PO-')}, ${v.id}, ${wh.id}, ${o.request ?? null}, ${o.status}, ${day(-o.daysAgo)}, ${day(-o.daysAgo + 2)},
                ${v.payment_terms_days}, 'intra', ${tt.subtotal}, ${tt.tax}, ${tt.total}, ${tt.total > 50000 ? 2 : 1}, ${o.notes ?? ''}, gen_random_uuid(), ${pm}, now() - ${o.daysAgo + ' days'}::interval)
        RETURNING id, number`;
      for (const [i, [n, q, r]] of ls.entries()) {
        await tx`INSERT INTO purchase_order_lines (tenant_id, order_id, line_no, product_id, unit_id, factor, qty, rate, gst_rate)
          VALUES (${t.id}, ${po.id}, ${i + 1}, ${P(n).id}, ${P(n).unit_id}, ${P(n).factor ?? 1}, ${q}, ${r}, ${P(n).gst_rate})`;
      }
      for (const [i, by] of o.approvers.entries()) {
        await tx`INSERT INTO approvals (tenant_id, doc_type, doc_id, level, decision, note, decided_by, decided_at)
          VALUES (${t.id}, 'purchase_order', ${po.id}, ${i + 1}, 'approved', ${o.request && i === 0 ? 'From approved request' : null}, ${by}, now() - ${o.daysAgo + ' days'}::interval)`;
      }
      return po;
    });
  }
  // received: [product, received, rejected, reason?]
  async function receive(po: { id: string; number: string }, got: [string, number, number, string?][], daysAgo: number) {
    return as(wm, async (tx) => {
      const lines = await tx<{ id: string; product_id: string; factor: string; rate: string; qty: string }[]>`SELECT id, product_id, factor, rate, qty FROM purchase_order_lines WHERE order_id = ${po.id}`;
      const number = await num(tx, 'goods_receipt', 'GRN-');
      const [mv] = await tx<{ id: string }[]>`INSERT INTO stock_movements (tenant_id, number, movement_type, to_type, to_id, notes, idempotency_key, created_by, created_at)
        VALUES (${t.id}, ${number}, 'grn', 'warehouse', ${wh.id}, ${'Against ' + po.number}, gen_random_uuid(), ${wm}, now()) RETURNING id`;
      const [g] = await tx<{ id: string }[]>`INSERT INTO goods_receipts (tenant_id, number, order_id, vendor_id, warehouse_id, received_on, challan_no, movement_id, idempotency_key, created_by, created_at)
        SELECT ${t.id}, ${number}, id, vendor_id, warehouse_id, ${day(-daysAgo)}, ${'CH-' + (1000 + daysAgo)}, ${mv.id}, gen_random_uuid(), ${wm}, now() - ${daysAgo + ' days'}::interval
        FROM purchase_orders WHERE id = ${po.id} RETURNING id`;
      for (const [n, rec, rej, reason] of got) {
        const p = P(n), ol = lines.find((l) => l.product_id === p.id)!;
        const accepted = rec - rej;
        await tx`INSERT INTO goods_receipt_lines (tenant_id, receipt_id, order_line_id, product_id, received_qty, accepted_qty, rejected_qty, reject_reason, expiry_date)
          VALUES (${t.id}, ${g.id}, ${ol.id}, ${p.id}, ${rec}, ${accepted}, ${rej}, ${reason ?? null}, ${p.track_batches ? day(p.shelf_life_days ?? 30) : null})`;
        if (accepted > 0) {
          const b = p.track_batches ? (await tx<{ id: string }[]>`INSERT INTO stock_batches (tenant_id, product_id, batch_no, expiry_date, mfg_date)
              VALUES (${t.id}, ${p.id}, ${number}, ${day(p.shelf_life_days ?? 30)}, ${day(-daysAgo)}) ON CONFLICT DO NOTHING RETURNING id`)[0]?.id ?? null : null;
          await tx`SELECT * FROM stock_post(${mv.id}, ${p.id}, 'warehouse', ${wh.id}, ${accepted * Number(ol.factor)}::numeric, ${Number(ol.rate) / Number(ol.factor)}::numeric, ${b}::uuid)`;
        }
      }
      const [{ left }] = await tx`SELECT coalesce(sum(greatest(l.qty - l.cancelled_qty - coalesce((SELECT sum(g.accepted_qty) FROM goods_receipt_lines g WHERE g.order_line_id = l.id), 0), 0)), 0) AS left
                                  FROM purchase_order_lines l WHERE l.order_id = ${po.id}`;
      await tx`UPDATE purchase_orders SET status = ${Number(left) > 0 ? 'partly_received' : 'received'} WHERE id = ${po.id}`;
      return g.id;
    });
  }
  async function bill(vendor: string, invNo: string, ls: L[], daysAgo: number, orderId?: string) {
    return as(acc, async (tx) => {
      const v = V(vendor), tt = totals(ls);
      const [b] = await tx<{ id: string }[]>`INSERT INTO purchase_invoices (tenant_id, number, vendor_id, order_id, vendor_invoice_no, invoice_date, due_date, tax_type,
          subtotal, cgst, sgst, total, idempotency_key, created_by, created_at)
        VALUES (${t.id}, ${await num(tx, 'purchase_invoice', 'BILL-')}, ${v.id}, ${orderId ?? null}, ${invNo}, ${day(-daysAgo)}, ${day(-daysAgo + v.payment_terms_days)}, 'intra',
                ${tt.subtotal}, ${tt.cgst}, ${tt.sgst}, ${tt.total}, gen_random_uuid(), ${acc}, now() - ${daysAgo + ' days'}::interval) RETURNING id`;
      for (const [i, [n, q, r]] of ls.entries()) {
        await tx`INSERT INTO purchase_invoice_lines (tenant_id, invoice_id, product_id, description, qty, unit_id, rate, gst_rate, taxable, tax)
          VALUES (${t.id}, ${b.id}, ${P(n).id}, ${P(n).name}, ${q}, ${P(n).unit_id}, ${r}, ${P(n).gst_rate}, ${tt.rows[i].taxable}, ${tt.rows[i].tax})`;
      }
      return { id: b.id, total: tt.total };
    });
  }
  async function pay(vendor: string, amount: number, method: string, ref: string | null, daysAgo: number, settle: [string, number][], status = 'posted') {
    return as(acc, async (tx) => {
      const [p] = await tx<{ id: string }[]>`INSERT INTO vendor_payments (tenant_id, number, vendor_id, amount, method, reference, paid_on, status, planned_allocations, idempotency_key, created_by, created_at)
        VALUES (${t.id}, ${await num(tx, 'vendor_payment', 'PAY-')}, ${V(vendor).id}, ${amount}, ${method}, ${ref}, ${day(-daysAgo)}, ${status},
                ${status === 'pending_approval' ? sql.json(settle.map(([invoiceId, a]) => ({ invoiceId, amount: a }))) : null}, gen_random_uuid(), ${acc}, now() - ${daysAgo + ' days'}::interval) RETURNING id`;
      if (status === 'posted') for (const [inv, a] of settle) await tx`SELECT allocate_to_invoice(${inv}::uuid, ${p.id}::uuid, NULL::uuid, ${a}::numeric, NULL)`;
      return p.id;
    });
  }

  const steps = async () => {
  // 1) Purchase raises a request for vegetables; the owner approves; PO from the request, partly received (1 bag of potato damaged).
  const pr1 = await as(pm, async (tx) => {
    const [r] = await tx<{ id: string }[]>`INSERT INTO purchase_requests (tenant_id, number, warehouse_id, needed_by, status, notes, decided_by, decided_at, idempotency_key, requested_by, created_at)
      VALUES (${t.id}, ${await num(tx, 'purchase_request', 'PR-')}, ${wh.id}, ${day(-3)}, 'ordered', 'Weekend rush', ${owner}, now() - interval '5 days', gen_random_uuid(), ${pm}, now() - interval '6 days') RETURNING id`;
    for (const [n, q] of [['Potato', 10], ['Onion', 5]] as const) {
      await tx`INSERT INTO purchase_request_lines (tenant_id, request_id, product_id, unit_id, qty, vendor_id) VALUES (${t.id}, ${r.id}, ${P(n).id}, ${P(n).unit_id}, ${q}, ${V('Shree Krishna').id})`;
    }
    await tx`INSERT INTO approvals (tenant_id, doc_type, doc_id, level, decision, decided_by, decided_at) VALUES (${t.id}, 'purchase_request', ${r.id}, 1, 'approved', ${owner}, now() - interval '5 days')`;
    return r.id;
  });
  const po1 = await order('Shree Krishna', [['Potato', 10, 1200], ['Onion', 5, 1000]], { request: pr1, status: 'sent', approvers: [owner], daysAgo: 5 });
  await receive(po1, [['Potato', 10, 1, 'Damaged']], 3);

  // 2) Spices: fully received, billed 22 days ago (15-day terms → overdue), part paid, plus a credit note for a rate difference.
  const spices: L[] = [['Kala chana', 10, 2400], ['Tamarind', 20, 140], ['Panipuri masala', 30, 220]];
  const po2 = await order('Ambica', spices, { status: 'sent', approvers: [owner], daysAgo: 25 });
  await receive(po2, spices.map(([n, q]) => [n, q, 0]), 23);
  const b1 = await bill('Ambica', 'AMT/2231', spices, 22, po2.id); // due 7 days ago → overdue reminder today
  await pay('Ambica', 15000, 'neft', 'NEFT20261101A', 10, [[b1.id, 15000]]);
  await as(acc, async (tx) => {
    const [n] = await tx<{ id: string }[]>`INSERT INTO vendor_notes (tenant_id, number, vendor_id, kind, amount, note_date, reason, vendor_note_no, invoice_id, idempotency_key, created_by)
      VALUES (${t.id}, ${await num(tx, 'vendor_credit_note', 'CN-')}, ${V('Ambica').id}, 'credit', 600, ${day(-8)}, 'Rate charged above agreed price on Tamarind', 'AMT-CN-17', ${b1.id}, gen_random_uuid(), ${acc}) RETURNING id`;
    await tx`SELECT allocate_to_invoice(${b1.id}::uuid, NULL::uuid, ${n.id}::uuid, 600::numeric, NULL)`;
  });

  // 3) Puri bill due in 3 days (7-day terms), not yet paid. 4) Dairy bill fully paid by UPI.
  await bill('Jay Bhavani', 'JBP-118', [['Puri (ready', 20, 600]], 4); // due in 3 days → upcoming reminder
  const b3 = await bill('Sardar Dairy', 'SD/4410', [['Curd', 40, 70]], 4);
  await pay('Sardar Dairy', b3.total, 'upi', 'UPI4410992', 2, [[b3.id, b3.total]]);

  // 5) Big packaging order: above ₹50,000 → needs two approvers; the owner gave level 1, level 2 is waiting.
  await order('Gujarat Packaging', [['Paper plates', 400, 85], ['Paper bowls', 200, 75], ['Carry bags', 150, 60]], { status: 'pending_approval', approvers: [owner], daysAgo: 1, notes: 'Diwali stock-up' });
  // 6) A request still waiting, and a large advance payment waiting for approval.
  await as(pm, async (tx) => {
    const [r] = await tx<{ id: string }[]>`INSERT INTO purchase_requests (tenant_id, number, warehouse_id, needed_by, idempotency_key, requested_by)
      VALUES (${t.id}, ${await num(tx, 'purchase_request', 'PR-')}, ${wh.id}, ${day(2)}, gen_random_uuid(), ${pm}) RETURNING id`;
    for (const [n, q] of [['Jaggery', 15], ['Tissue napkins', 40]] as const) {
      await tx`INSERT INTO purchase_request_lines (tenant_id, request_id, product_id, unit_id, qty) VALUES (${t.id}, ${r.id}, ${P(n).id}, ${P(n).unit_id}, ${q})`;
    }
  });
  await pay('Gujarat Packaging', 30000, 'rtgs', 'RTGS2026GP001', 0, [], 'pending_approval');
  };
  await sql.begin(async (tx) => { outer = tx; await steps(); });
  const [{ n }] = await sql<{ n: number }[]>`SELECT generate_payment_reminders(current_date) AS n`;
  console.log(`created: Iscon purchases (2 requests, 3 orders, 2 receipts, 3 bills, 3 payments, 1 credit note, ${n} reminders)`);
}
await seedPurchases();
// ---------- Phase 5 franchise orders for Iscon (skipped if any outlet order exists) ----------
// Same path as the app: order → approval → dispatch (warehouse stock out, FEFO) → receipt (good qty in) → invoice → payment.
async function seedFranchise() {
  const [t] = await sql<{ id: string }[]>`SELECT tenant_id AS id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local'`;
  const [done] = await sql`SELECT 1 FROM franchise_orders WHERE tenant_id = ${t.id} LIMIT 1`;
  if (done) return console.log('exists: Iscon outlet orders');
  const user = async (email: string) => (await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`)[0].id;
  const owner = await user('owner@iscon.local'), wm = await user('warehouse@iscon.local'), acc = await user('accounts@iscon.local');
  const f1 = await user('franchise1@iscon.local'), f2 = await user('franchise2@iscon.local');
  const [wh] = await sql<{ id: string }[]>`SELECT id FROM warehouses WHERE tenant_id = ${t.id} AND code = 'WH-01'`;
  const outlets = await sql<{ id: string; name: string }[]>`SELECT id, name FROM outlets WHERE tenant_id = ${t.id} ORDER BY code`;
  const prods = await sql<{ id: string; name: string; unit_id: string; gst_rate: string; cost: string }[]>`
    SELECT p.id, p.name, p.stock_unit_id AS unit_id, p.gst_rate, p.purchase_price / coalesce(pu.factor, 1) AS cost
    FROM products p LEFT JOIN product_units pu ON pu.product_id = p.id AND pu.unit_id = p.purchase_unit_id WHERE p.tenant_id = ${t.id}`;
  const P = (name: string) => prods.find((p) => p.name.startsWith(name))!;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toISOString().slice(0, 10); };
  // Head Office price list: a fixed franchise price on a few items, the rest at cost + 10% markup.
  const fixed: Record<string, number> = { Puri: 0, 'Panipuri masala': 0, 'Sweet tamarind': 0 };
  for (const n of Object.keys(fixed)) {
    fixed[n] = r2(Number(P(n).cost) * 1.2);
    await sql`UPDATE products SET franchise_price = ${fixed[n]}, is_orderable = true WHERE id = ${P(n).id}`;
  }
  await sql`UPDATE outlets SET credit_limit = 25000 WHERE id = ${outlets[0].id}`;
  await sql`UPDATE outlets SET credit_limit = 10000, payment_terms_days = 10 WHERE id = ${outlets[4].id}`;
  const rate = (n: string) => fixed[Object.keys(fixed).find((k) => n.startsWith(k)) ?? ''] ?? r2(Number(P(n).cost) * 1.1);

  let outer!: postgres.TransactionSql;
  const as = async <T,>(userId: string, fn: (tx: postgres.TransactionSql) => Promise<T>) => {
    await outer`SELECT set_config('app.tenant_id', ${t.id}, true), set_config('app.user_id', ${userId}, true)`;
    return fn(outer);
  };
  const num = async (tx: postgres.TransactionSql, key: string, prefix: string) => (await tx<{ n: string }[]>`SELECT next_number(${key}, ${prefix}, 5) AS n`)[0].n;
  type L = [string, number]; // product, qty in stock unit
  const tax = (ls: { q: number; rate: number; gst: number }[]) => {
    const rows = ls.map((l) => { const taxable = r2(l.q * l.rate); return { taxable, tax: r2(taxable * l.gst / 100) }; });
    const subtotal = r2(rows.reduce((a, x) => a + x.taxable, 0)), tt = r2(rows.reduce((a, x) => a + x.tax, 0));
    return { rows, subtotal, tax: tt, cgst: r2(tt / 2), sgst: r2(tt - r2(tt / 2)), total: r2(subtotal + tt) };
  };

  async function order(outlet: number, by: string, ls: L[], daysAgo: number, notes = '') {
    return as(by, async (tx) => {
      const tt = tax(ls.map(([n, q]) => ({ q, rate: rate(n), gst: Number(P(n).gst_rate) })));
      const [o] = await tx<{ id: string; number: string }[]>`INSERT INTO franchise_orders (tenant_id, number, outlet_id, warehouse_id, needed_by, tax_type, subtotal, tax_total, total,
          notes, idempotency_key, created_by, created_at)
        VALUES (${t.id}, ${await num(tx, 'franchise_order', 'FO-')}, ${outlets[outlet].id}, ${wh.id}, ${day(-daysAgo + 1)}, 'intra', ${tt.subtotal}, ${tt.tax}, ${tt.total},
                ${notes}, gen_random_uuid(), ${by}, now() - ${daysAgo + ' days'}::interval) RETURNING id, number`;
      for (const [i, [n, q]] of ls.entries()) {
        await tx`INSERT INTO franchise_order_lines (tenant_id, order_id, line_no, product_id, unit_id, factor, qty, rate, gst_rate)
          VALUES (${t.id}, ${o.id}, ${i + 1}, ${P(n).id}, ${P(n).unit_id}, 1, ${q}, ${rate(n)}, ${P(n).gst_rate})`;
      }
      return { ...o, outlet, ls };
    });
  }
  type O = Awaited<ReturnType<typeof order>>;
  const approve = (o: O, daysAgo: number) => as(owner, async (tx) => {
    await tx`UPDATE franchise_order_lines SET approved_qty = qty WHERE order_id = ${o.id}`;
    await tx`UPDATE franchise_orders SET status = 'approved', decided_by = ${owner}, decided_at = now() - ${daysAgo + ' days'}::interval WHERE id = ${o.id}`;
  });
  const dispatch = (o: O, daysAgo: number) => as(wm, async (tx) => {
    const [mv] = await tx<{ id: string }[]>`INSERT INTO stock_movements (tenant_id, number, movement_type, from_type, from_id, to_type, to_id, reference, notes, idempotency_key, created_by)
      VALUES (${t.id}, ${await num(tx, 'mv_dispatch', 'DSP-')}, 'dispatch', 'warehouse', ${wh.id}, 'outlet', ${outlets[o.outlet].id}, ${o.number},
              ${o.number + ' to ' + outlets[o.outlet].name}, gen_random_uuid(), ${wm}) RETURNING id`;
    await tx`UPDATE franchise_order_lines SET dispatched_qty = approved_qty WHERE order_id = ${o.id}`;
    for (const [n, q] of o.ls) await tx`SELECT * FROM stock_post(${mv.id}, ${P(n).id}, 'warehouse', ${wh.id}, ${-q}::numeric)`;
    await tx`UPDATE franchise_orders SET status = 'dispatched', dispatch_movement_id = ${mv.id}, vehicle_no = 'GJ01AB1234', dispatched_by = ${wm},
             dispatched_at = now() - ${daysAgo + ' days'}::interval WHERE id = ${o.id}`;
    return mv.id;
  });
  // damaged: [product, qty, remark]
  const receive = (o: O, dmv: string, by: string, daysAgo: number, damaged: [string, number, string][] = []) => as(by, async (tx) => {
    const [mv] = await tx<{ id: string }[]>`INSERT INTO stock_movements (tenant_id, number, movement_type, to_type, to_id, reference, notes, idempotency_key, created_by)
      VALUES (${t.id}, ${await num(tx, 'mv_order_receipt', 'RCV-')}, 'order_receipt', 'outlet', ${outlets[o.outlet].id}, ${o.number}, ${'Received ' + o.number}, gen_random_uuid(), ${by}) RETURNING id`;
    const billed: { n: string; q: number }[] = [];
    for (const [n, q] of o.ls) {
      const bad = damaged.find((d) => n.startsWith(d[0]));
      const good = q - (bad?.[1] ?? 0);
      await tx`UPDATE franchise_order_lines SET received_qty = ${q}, damaged_qty = ${bad?.[1] ?? 0}, receipt_remark = ${bad?.[2] ?? null} WHERE order_id = ${o.id} AND product_id = ${P(n).id}`;
      let left = good;
      for (const s of await tx<{ batch_id: string | null; qty: string; unit_cost: string }[]>`SELECT batch_id, -qty AS qty, unit_cost FROM stock_ledger WHERE movement_id = ${dmv} AND product_id = ${P(n).id} ORDER BY id`) {
        if (left <= 1e-9) break;
        const take = Math.min(left, Number(s.qty));
        await tx`SELECT * FROM stock_post(${mv.id}, ${P(n).id}, 'outlet', ${outlets[o.outlet].id}, ${take}::numeric, ${s.unit_cost}::numeric, ${s.batch_id}::uuid)`;
        left -= take;
      }
      if (good > 0) billed.push({ n, q: good });
    }
    await tx`UPDATE franchise_orders SET status = 'received', receipt_movement_id = ${mv.id}, received_by = ${by}, received_at = now() - ${daysAgo + ' days'}::interval WHERE id = ${o.id}`;
    const tt = tax(billed.map((b) => ({ q: b.q, rate: rate(b.n), gst: Number(P(b.n).gst_rate) })));
    const [{ terms }] = await tx<{ terms: number }[]>`SELECT payment_terms_days AS terms FROM outlets WHERE id = ${outlets[o.outlet].id}`;
    const [inv] = await tx<{ id: string }[]>`INSERT INTO franchise_invoices (tenant_id, number, outlet_id, order_id, invoice_date, due_date, tax_type, subtotal, cgst, sgst, igst, total, created_by, created_at)
      VALUES (${t.id}, ${await num(tx, 'franchise_invoice', 'FI-')}, ${outlets[o.outlet].id}, ${o.id}, ${day(-daysAgo)}, ${day(-daysAgo + terms)}, 'intra',
              ${tt.subtotal}, ${tt.cgst}, ${tt.sgst}, 0, ${tt.total}, ${by}, now() - ${daysAgo + ' days'}::interval) RETURNING id`;
    for (const [i, b] of billed.entries()) {
      await tx`INSERT INTO franchise_invoice_lines (tenant_id, invoice_id, product_id, description, qty, unit_id, rate, gst_rate, taxable, tax)
        VALUES (${t.id}, ${inv.id}, ${P(b.n).id}, ${P(b.n).name}, ${b.q}, ${P(b.n).unit_id}, ${rate(b.n)}, ${P(b.n).gst_rate}, ${tt.rows[i].taxable}, ${tt.rows[i].tax})`;
    }
    return { id: inv.id, total: tt.total };
  });
  const payment = (outlet: number, by: string, amount: number, method: string, ref: string, daysAgo: number, post: boolean) => as(by, async (tx) => {
    const [p] = await tx<{ id: string }[]>`INSERT INTO franchise_payments (tenant_id, number, outlet_id, amount, method, reference, paid_on, notes, idempotency_key, created_by, created_at)
      VALUES (${t.id}, ${await num(tx, 'franchise_payment', 'FP-')}, ${outlets[outlet].id}, ${amount}, ${method}, ${ref}, ${day(-daysAgo)}, '', gen_random_uuid(), ${by},
              now() - ${daysAgo + ' days'}::interval) RETURNING id`;
    if (post) { await as(acc, (t2) => t2`SELECT set_franchise_payment_status(${p.id}::uuid, 'posted', 'Seen in bank statement')`); }
    return p.id;
  });

  const steps = async () => {
    // 1) CG Road Cart: received 9 days ago with 20 plates damaged → invoice due 2 days ago, part paid → overdue.
    const a = await order(0, f1, [['Puri', 5], ['Potato', 10], ['Paper plates', 300], ['Panipuri masala', 2]], 10, 'Weekend stock');
    await approve(a, 10);
    const da = await dispatch(a, 10);
    const inv = await receive(a, da, f1, 9, [['Paper plates', 20, 'Packet torn, plates wet']]);
    await payment(0, f1, Math.floor(inv.total / 2), 'upi', 'UPI88213001', 5, true);
    // 2) Satellite Cart: sent yesterday, on the way.
    const b = await order(1, f1, [['Puri', 4], ['Sweet tamarind', 3], ['Nylon sev', 2]], 2);
    await approve(b, 2);
    await dispatch(b, 1);
    // 3) Manek Chowk Cart: placed today, waiting for approval. 4) Vastrapur Lake Kiosk: approved, to pack.
    await order(2, f1, [['Potato', 8], ['Kala chana', 3], ['Paper plates', 200]], 0, 'Running low on potatoes');
    const d = await order(3, f2, [['Puri', 3], ['Panipuri masala', 1], ['Paper plates', 200]], 1);
    await approve(d, 0);
    // 5) Bopal Cart reports an advance payment; accounts has not checked it yet.
    await payment(4, f2, 2000, 'upi', 'UPI77120455', 0, false);
  };
  await sql.begin(async (tx) => { outer = tx; await steps(); });
  console.log('created: Iscon outlet orders (4 orders, 1 invoice, 2 outlet payments, franchise prices, credit limits)');
}
await seedFranchise();
// ---------- Phase 6 recipes and sales for Iscon (skipped if any sales entry exists) ----------
// Same maths as src/lib/sales.ts postSale(): menu price, GST inside the price, theoretical use = sold ÷ yield × qty × factor × (1 + loss %).
async function seedSales() {
  const [t] = await sql<{ id: string }[]>`SELECT tenant_id AS id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local'`;
  const [done] = await sql`SELECT 1 FROM sales_entries WHERE tenant_id = ${t.id} LIMIT 1`;
  if (done) return console.log('exists: Iscon sales');
  const user = async (email: string) => (await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`)[0].id;
  const owner = await user('owner@iscon.local'), om = await user('outlet1@iscon.local'), f1 = await user('franchise1@iscon.local'), f2 = await user('franchise2@iscon.local');
  const outlets = await sql<{ id: string; name: string }[]>`SELECT id, name FROM outlets WHERE tenant_id = ${t.id} ORDER BY code`;
  const prods = await sql<{ id: string; name: string; price: string | null; gst: string }[]>`SELECT id, name, selling_price AS price, gst_rate AS gst FROM products WHERE tenant_id = ${t.id}`;
  const P = (n: string) => prods.find((p) => p.name.startsWith(n))!;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const day = (offset: number) => { const d = new Date(Date.now() + 5.5 * 3600e3); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
  // Recipes per plate: [material, qty, usage unit code, loss %]
  const R: Record<string, [string, number, string, number][]> = {
    'Panipuri (6 pcs)': [['Puri', 0.06, 'packet', 3], ['Potato', 40, 'g', 0], ['Kala chana', 15, 'g', 0], ['Panipuri masala', 8, 'g', 0], ['Sweet tamarind', 20, 'ml', 0], ['Mint', 5, 'g', 5], ['Paper plates', 1, 'pcs', 2]],
    'Jumbo panipuri (10 pcs)': [['Puri', 0.1, 'packet', 3], ['Potato', 60, 'g', 0], ['Kala chana', 25, 'g', 0], ['Panipuri masala', 12, 'g', 0], ['Sweet tamarind', 30, 'ml', 0], ['Paper plates', 1, 'pcs', 2]],
    'Dahi puri': [['Puri', 0.06, 'packet', 3], ['Potato', 40, 'g', 0], ['Curd', 60, 'g', 0], ['Sweet tamarind', 25, 'ml', 0], ['Nylon sev', 10, 'g', 0], ['Paper plates', 1, 'pcs', 2]],
    'Sev puri': [['Puri', 0.06, 'packet', 3], ['Potato', 40, 'g', 0], ['Onion', 15, 'g', 0], ['Nylon sev', 20, 'g', 0], ['Sweet tamarind', 20, 'ml', 0], ['Paper plates', 1, 'pcs', 2]],
    'Bhel puri': [['Puri', 0.03, 'packet', 0], ['Onion', 20, 'g', 0], ['Nylon sev', 25, 'g', 0], ['Sweet tamarind', 20, 'ml', 0], ['Paper bowls', 1, 'pcs', 2]],
  };
  await sql.begin(async (tx) => {
    await tx`SELECT set_config('app.tenant_id', ${t.id}, true), set_config('app.user_id', ${owner}, true)`;
    for (const [menu, lines] of Object.entries(R)) {
      const [r] = await tx<{ id: string }[]>`INSERT INTO recipes (tenant_id, product_id, version, yield_qty, created_by) VALUES (${t.id}, ${P(menu).id}, 1, 1, ${owner}) RETURNING id`;
      for (const [i, [m, q, unit, loss]] of lines.entries()) {
        const [u] = await tx<{ id: string; factor: string }[]>`
          SELECT un.id, coalesce(pu.factor, 1) AS factor FROM units un LEFT JOIN product_units pu ON pu.unit_id = un.id AND pu.product_id = ${P(m).id}
          WHERE un.tenant_id = ${t.id} AND un.code = ${unit}`;
        await tx`INSERT INTO recipe_lines (tenant_id, recipe_id, line_no, product_id, qty, unit_id, factor, wastage_percent)
                 VALUES (${t.id}, ${r.id}, ${i + 1}, ${P(m).id}, ${q}, ${u.id}, ${u.factor}, ${loss})`;
      }
    }
    // A week of sales. Bopal Cart and Vastrapur have not entered today yet; Manek Chowk entered today late.
    const mix: [string, number][] = [['Panipuri (6 pcs)', 110], ['Jumbo panipuri (10 pcs)', 22], ['Dahi puri', 34], ['Sev puri', 38], ['Bhel puri', 25], ['Ragda pattice', 12]];
    let n = 0;
    for (let d = -6; d <= 0; d++) {
      for (const [oi, o] of outlets.entries()) {
        if (d === 0 && oi >= 3) continue;
        const by = oi === 0 ? om : oi < 3 ? f1 : f2;
        const scale = (1 - oi * 0.12) * (1 + ((d + 7) % 3) * 0.08);
        const lines = mix.map(([name, q]) => ({ p: P(name), qty: Math.max(1, Math.round(q * scale)) })).map((l) => {
          const amount = r2(l.qty * Number(l.p.price)), g = Number(l.p.gst);
          return { ...l, amount, tax: r2(amount * g / (100 + g)) };
        });
        const gross = r2(lines.reduce((a, l) => a + l.amount, 0)), tax = r2(lines.reduce((a, l) => a + l.tax, 0));
        const upi = r2(Math.round(gross * 0.45)), cash = r2(gross - upi);
        await tx`SELECT set_config('app.user_id', ${by}, true)`;
        const [e] = await tx<{ id: string }[]>`
          INSERT INTO sales_entries (tenant_id, number, outlet_id, business_date, source, gross, discount, net, tax, cash, upi, idempotency_key, created_by, created_at)
          VALUES (${t.id}, (SELECT next_number('sales_entry', 'SAL-', 5)), ${o.id}, ${day(d)}, 'manual', ${gross}, 0, ${gross}, ${tax}, ${cash}, ${upi},
                  gen_random_uuid(), ${by}, ${day(d)}::date + interval '22 hours' - interval '330 minutes') RETURNING id`;
        for (const l of lines) {
          await tx`INSERT INTO sales_lines (tenant_id, entry_id, product_id, qty, rate, amount, gst_rate, recipe_id)
            VALUES (${t.id}, ${e.id}, ${l.p.id}, ${l.qty}, ${l.p.price}, ${l.amount}, ${l.p.gst}, (SELECT id FROM recipes WHERE product_id = ${l.p.id} AND status = 'active'))`;
        }
        await tx`INSERT INTO sales_consumption (tenant_id, entry_id, product_id, qty, unit_cost)
          SELECT ${t.id}, ${e.id}, rl.product_id, sum(sl.qty / r.yield_qty * rl.qty * rl.factor * (1 + rl.wastage_percent / 100)),
                 max(coalesce(nullif(b.avg_cost, 0), m.purchase_price / coalesce(pu.factor, 1)))
          FROM sales_lines sl JOIN recipes r ON r.id = sl.recipe_id JOIN recipe_lines rl ON rl.recipe_id = r.id JOIN products m ON m.id = rl.product_id
          LEFT JOIN product_units pu ON pu.product_id = m.id AND pu.unit_id = m.purchase_unit_id
          LEFT JOIN stock_balances b ON b.product_id = m.id AND b.location_type = 'outlet' AND b.location_id = ${o.id}
          WHERE sl.entry_id = ${e.id} GROUP BY rl.product_id`;
        n++;
      }
    }
    console.log(`created: Iscon recipes (${Object.keys(R).length}) and sales (${n} daily entries)`);
  });
}
await seedSales();
await seedExpenses();
// ---------- Phase 7 expenses for Iscon (skipped if any expense exists) ----------
async function seedExpenses() {
  const [t] = await sql<{ id: string }[]>`SELECT tenant_id AS id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local'`;
  const [done] = await sql`SELECT 1 FROM expenses WHERE tenant_id = ${t.id} LIMIT 1`;
  if (done) return console.log('exists: Iscon expenses');
  const user = async (email: string) => (await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`)[0].id;
  const accounts = await user('accounts@iscon.local'), om = await user('outlet1@iscon.local'), f2 = await user('franchise2@iscon.local');
  const out = async (name: string) => (await sql<{ id: string }[]>`SELECT id FROM outlets WHERE tenant_id = ${t.id} AND name = ${name}`)[0].id;
  const cg = await out('CG Road Cart'), bopal = await out('Bopal Cart');
  const [wh] = await sql<{ id: string }[]>`SELECT id FROM warehouses WHERE tenant_id = ${t.id} AND code = 'WH-01'`;
  // Look everything up before the transaction: the seed pool has one connection, so a query on `sql` inside sql.begin waits forever.
  const cats = new Map((await sql<{ id: string; name: string }[]>`SELECT id, name FROM expense_categories WHERE tenant_id = ${t.id}`).map((c) => [c.name, c.id]));
  const cat = async (n: string) => cats.get(n)!;
  const owner = await user('owner@iscon.local');
  const day = (offset: number) => { const d = new Date(Date.now() + 5.5 * 3600e3); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
  const month = day(0).slice(0, 7);
  await sql.begin(async (tx) => {
    await tx`SELECT set_config('app.tenant_id', ${t.id}, true), set_config('app.user_id', ${accounts}, true)`;
    await tx`UPDATE expense_settings SET auto_approve_below = 500 WHERE tenant_id = ${t.id}`;
    // [place, outlet, warehouse, category, days ago, amount, GST, method, paid to, by, approve?]
    const rows: [string, string | null, string | null, string, number, number, number, string, string, string, boolean][] = [
      ['outlet', cg, null, 'Gas / LPG', 3, 1850, 88.1, 'cash', 'Shree Gas Agency', om, true],
      ['outlet', cg, null, 'Repairs', 1, 1200, 0, 'upi', 'Ramesh Fabrication', om, false],
      ['outlet', bopal, null, 'Transport', 2, 650, 0, 'cash', 'Auto rickshaw', f2, true],
      ['warehouse', null, wh.id, 'Electricity', 4, 9440, 1440, 'bank_transfer', 'Torrent Power', accounts, false],
      ['head_office', null, null, 'Marketing', 5, 5900, 900, 'upi', 'Print Point', accounts, false],
    ];
    for (const [loc, o, w, c, ago, amount, gst, method, to, by, approve] of rows) {
      await tx`SELECT set_config('app.user_id', ${by}, true)`;
      const [e] = await tx<{ id: string }[]>`
        INSERT INTO expenses (tenant_id, number, location_type, outlet_id, warehouse_id, category_id, expense_date, amount, gst_amount, payment_method, paid_to, idempotency_key, created_by)
        VALUES (${t.id}, (SELECT next_number('expense', 'EXP-', 5)), ${loc}, ${o}, ${w}, ${await cat(c)}, ${day(-ago)}, ${amount}, ${gst}, ${method}, ${to}, gen_random_uuid(), ${by}) RETURNING id`;
      const checker = by === accounts ? owner : accounts;
      if (approve) await tx`UPDATE expenses SET status = 'approved', decided_by = ${checker}, decided_at = now() WHERE id = ${e.id}`;
    }
    await tx`INSERT INTO recurring_expenses (tenant_id, name, location_type, outlet_id, category_id, amount, payment_method, paid_to, day_of_month, starts_on, created_by)
             VALUES (${t.id}, 'CG Road cart space rent', 'outlet', ${cg}, ${await cat('Rent')}, 12000, 'bank_transfer', 'Navrangpura Market Assn.', 1, ${month + '-01'}, ${accounts})`;
    await tx`INSERT INTO budgets (tenant_id, period, category_id, location_type, outlet_id, amount, created_by)
             VALUES (${t.id}, ${month}, ${await cat('Gas / LPG')}, 'outlet', ${cg}, 1500, ${accounts}), (${t.id}, ${month}, ${await cat('Repairs')}, 'outlet', ${cg}, 3000, ${accounts})`;
  });
  await sql`SELECT generate_recurring_expenses(${day(0)}::date, ${t.id}::uuid)`;
  console.log('created: Iscon expenses (5 expenses, 1 monthly rent, 2 budgets; CG Road gas is over budget)');
}
// Both seeded businesses are demo data: one-click demo login and SAMPLE previews work only for them (and only with DEMO_MODE=true).
await sql`UPDATE tenants SET is_demo = true WHERE id IN (SELECT tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email IN ('owner@iscon.local','owner@chai.local'))`;

console.log(`\nAll demo accounts use password: ${DEMO_PASSWORD}`);
console.log('Super Admin: admin@platform.local   Iscon admin: owner@iscon.local   Other tenant: owner@chai.local');
await sql.end();
