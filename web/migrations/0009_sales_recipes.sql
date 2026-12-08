-- Phase 6: recipes (BOM) with versions → outlet sales (manual, file import, POS API) → theoretical consumption
-- → theoretical vs actual consumption per outlet.
--
-- Sales do NOT take stock out. An outlet must always be able to record what it sold, even when its stock
-- figures are behind. What the recipes say should have been used (theoretical) is stored with each sale;
-- what was actually used comes from the stock ledger (stock used/issued, counts and adjustments).
-- The gap is the variance Phase 7 turns into risk alerts.

-- ---------- recipes ----------
-- A recipe is never edited: saving a change makes a new version and retires the old one, so past sales
-- keep pointing at the recipe that was valid when they happened.
CREATE TABLE recipes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  product_id    uuid NOT NULL,                              -- the menu item
  version       int NOT NULL CHECK (version > 0),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  yield_qty     numeric(18,4) NOT NULL DEFAULT 1 CHECK (yield_qty > 0),  -- menu units this recipe makes (stock unit of the menu item)
  notes         text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  retired_at    timestamptz,
  UNIQUE (tenant_id, product_id, version), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE UNIQUE INDEX recipes_one_active ON recipes (tenant_id, product_id) WHERE status = 'active';

CREATE TABLE recipe_lines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  recipe_id        uuid NOT NULL,
  line_no          int NOT NULL,
  product_id       uuid NOT NULL,                           -- material
  qty              numeric(18,6) NOT NULL CHECK (qty > 0),  -- in unit_id
  unit_id          uuid NOT NULL,
  factor           numeric(20,8) NOT NULL CHECK (factor > 0), -- stock units of the material in one unit_id (snapshot)
  wastage_percent  numeric(5,2) NOT NULL DEFAULT 0 CHECK (wastage_percent BETWEEN 0 AND 100), -- normal loss allowed
  UNIQUE (tenant_id, recipe_id, line_no), UNIQUE (tenant_id, recipe_id, product_id),
  FOREIGN KEY (tenant_id, recipe_id) REFERENCES recipes (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id)
);

-- ---------- sales ----------
CREATE TABLE sales_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  number          text NOT NULL,                            -- SAL-00001
  outlet_id       uuid NOT NULL,
  business_date   date NOT NULL,
  source          text NOT NULL CHECK (source IN ('manual','import','pos')),
  external_ref    text CHECK (length(external_ref) BETWEEN 1 AND 120), -- POS bill / import batch: the same ref is never posted twice
  gross           numeric(14,2) NOT NULL CHECK (gross >= 0),          -- selling prices incl. GST
  discount        numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  net             numeric(14,2) NOT NULL CHECK (net >= 0),
  tax             numeric(14,2) NOT NULL DEFAULT 0 CHECK (tax >= 0),   -- GST inside net
  cash            numeric(14,2) NOT NULL DEFAULT 0 CHECK (cash >= 0),
  upi             numeric(14,2) NOT NULL DEFAULT 0 CHECK (upi >= 0),
  card            numeric(14,2) NOT NULL DEFAULT 0 CHECK (card >= 0),
  other           numeric(14,2) NOT NULL DEFAULT 0 CHECK (other >= 0),
  status          text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
  status_note     text CHECK (length(status_note) <= 500),
  status_by       uuid REFERENCES users(id),
  status_at       timestamptz,
  notes           text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  idempotency_key uuid NOT NULL,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (net = gross - discount),
  CHECK (cash + upi + card + other = net),
  CHECK (status = 'posted' OR status_note IS NOT NULL),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, idempotency_key), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id)
);
CREATE UNIQUE INDEX sales_entries_external_ref ON sales_entries (tenant_id, outlet_id, source, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX sales_entries_outlet_date ON sales_entries (tenant_id, outlet_id, business_date);

CREATE TABLE sales_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  entry_id    uuid NOT NULL,
  product_id  uuid NOT NULL,
  qty         numeric(18,4) NOT NULL CHECK (qty > 0),       -- menu item's stock unit (plates, pieces)
  rate        numeric(14,2) NOT NULL CHECK (rate >= 0),     -- incl. GST
  amount      numeric(14,2) NOT NULL CHECK (amount >= 0),
  gst_rate    numeric(5,2) NOT NULL CHECK (gst_rate BETWEEN 0 AND 40),
  recipe_id   uuid,                                          -- recipe version used for consumption; NULL = no recipe
  UNIQUE (tenant_id, entry_id, product_id), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES sales_entries (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, recipe_id) REFERENCES recipes (tenant_id, id)
);

-- What the recipes say each sale used (stock unit of the material), with the cost at the time.
CREATE TABLE sales_consumption (
  id          bigserial PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  entry_id    uuid NOT NULL,
  product_id  uuid NOT NULL,
  qty         numeric(18,6) NOT NULL CHECK (qty > 0),
  unit_cost   numeric(14,4) NOT NULL CHECK (unit_cost >= 0),
  UNIQUE (tenant_id, entry_id, product_id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES sales_entries (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);

-- ---------- POS / integration keys ----------
-- Only a SHA-256 hash of the key is stored; the key itself is shown once when created.
CREATE TABLE api_keys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  name          text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
  prefix        text NOT NULL CHECK (prefix ~ '^isk_[a-z0-9]{8}$'),  -- shown in lists to tell keys apart
  key_hash      text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  outlet_ids    uuid[] NOT NULL DEFAULT '{}',                       -- empty = every outlet
  created_by    uuid NOT NULL REFERENCES users(id),                 -- sales posted with the key are recorded as this person
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  revoked_by    uuid REFERENCES users(id),
  last_used_at  timestamptz,
  UNIQUE (tenant_id, id)
);

-- ---------- grants, RLS, audit ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['recipes','recipe_lines','sales_entries','sales_lines','sales_consumption','api_keys'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_rows ON %I TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('CREATE POLICY platform_all ON %I TO erp_platform USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    EXECUTE format('GRANT SELECT ON %I TO erp_platform', t);
    IF t <> 'sales_consumption' THEN
      EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t || '_audit', t);
    END IF;
  END LOOP;
END $$;
GRANT USAGE ON SEQUENCE sales_consumption_id_seq TO erp_app;
-- Status columns only: amounts, items and dates are fixed once saved.
GRANT UPDATE (status, retired_at) ON recipes TO erp_app;
GRANT UPDATE (status, status_note, status_by, status_at) ON sales_entries TO erp_app;
GRANT UPDATE (revoked_at, revoked_by) ON api_keys TO erp_app;
GRANT UPDATE (last_used_at) ON api_keys TO erp_platform;
