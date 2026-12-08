-- Phase 2: master data — units, categories, products, vendors, warehouses, bins, outlets, documents.
-- Same rules as Phase 1: tenant_id on every row, RLS, composite FKs within a tenant, no DELETE grants, audited.

-- ---------- tenants: demo flag; tenant users may edit profile fields only ----------
ALTER TABLE tenants ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
REVOKE UPDATE ON tenants FROM erp_app;
GRANT UPDATE (name, legal_name, gstin, contact_email, contact_phone, state, city) ON tenants TO erp_app;

-- ---------- gap-free document numbers per tenant (VEN-0001, OUT-0001, …) ----------
CREATE TABLE document_sequences (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  key         text NOT NULL,
  last_value  bigint NOT NULL,
  PRIMARY KEY (tenant_id, key)
);
-- Row lock on the sequence row serialises concurrent callers; a rolled-back transaction leaves no gap.
CREATE FUNCTION next_number(p_key text, p_prefix text, p_width int DEFAULT 4) RETURNS text
LANGUAGE sql AS
$$
  INSERT INTO document_sequences AS s (tenant_id, key, last_value) VALUES (current_tenant_id(), p_key, 1)
  ON CONFLICT (tenant_id, key) DO UPDATE SET last_value = s.last_value + 1
  RETURNING p_prefix || lpad(last_value::text, p_width, '0')
$$;

-- ---------- units ----------
-- dimension: mass (base g), volume (base ml), count (base pcs), pack (box/packet/bottle: size differs per product)
CREATE TABLE units (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{0,15}$'),
  name            text NOT NULL,
  dimension       text NOT NULL CHECK (dimension IN ('mass','volume','count','pack')),
  factor_to_base  numeric(20,8) NOT NULL DEFAULT 1 CHECK (factor_to_base > 0),
  is_system       boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

CREATE FUNCTION seed_default_units(p_tenant uuid) RETURNS void LANGUAGE sql AS
$$
  INSERT INTO units (tenant_id, code, name, dimension, factor_to_base, is_system) VALUES
    (p_tenant, 'kg', 'Kilogram', 'mass', 1000, true),
    (p_tenant, 'g', 'Gram', 'mass', 1, true),
    (p_tenant, 'l', 'Litre', 'volume', 1000, true),
    (p_tenant, 'ml', 'Millilitre', 'volume', 1, true),
    (p_tenant, 'pcs', 'Piece', 'count', 1, true),
    (p_tenant, 'dozen', 'Dozen', 'count', 12, true),
    (p_tenant, 'plate', 'Plate', 'count', 1, true),
    (p_tenant, 'box', 'Box', 'pack', 1, true),
    (p_tenant, 'packet', 'Packet', 'pack', 1, true),
    (p_tenant, 'bag', 'Bag', 'pack', 1, true),
    (p_tenant, 'bottle', 'Bottle', 'pack', 1, true),
    (p_tenant, 'can', 'Can / Tin', 'pack', 1, true),
    (p_tenant, 'tray', 'Tray', 'pack', 1, true),
    (p_tenant, 'bundle', 'Bundle', 'pack', 1, true)
  ON CONFLICT (tenant_id, code) DO NOTHING
$$;
SELECT seed_default_units(id) FROM tenants;

-- ---------- product categories (free grouping inside a brand, e.g. "Spices") ----------
CREATE TABLE product_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  brand_id    uuid NOT NULL,
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 60),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, brand_id, name),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands (tenant_id, id)
);

-- ---------- documents (files stored in Postgres for now) ----------
CREATE TABLE documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  entity_type  text NOT NULL CHECK (entity_type IN ('vendor','product','warehouse','outlet','tenant')),
  entity_id    uuid NOT NULL,
  label        text NOT NULL DEFAULT '',
  file_name    text NOT NULL,
  mime_type    text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  size_bytes   int NOT NULL CHECK (size_bytes BETWEEN 1 AND 4194304),
  sha256       text NOT NULL,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  uploaded_by  uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX documents_entity ON documents (tenant_id, entity_type, entity_id);
-- ponytail: bytea in Postgres (simple, private, transactional). Move to Supabase Storage private buckets
-- when total files exceed ~1 GB; only documents.ts changes.
CREATE TABLE document_blobs (
  document_id  uuid PRIMARY KEY REFERENCES documents(id),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  content      bytea NOT NULL
);

-- ---------- products ----------
CREATE TABLE products (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  brand_id             uuid NOT NULL,
  sku                  text NOT NULL CHECK (sku ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{1,39}$'),
  barcode              text CHECK (barcode IS NULL OR barcode ~ '^[A-Za-z0-9-]{4,48}$'),
  name                 text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  description          text NOT NULL DEFAULT '',
  product_type         text NOT NULL CHECK (product_type IN
                         ('raw_material','semi_finished','finished','packaging','consumable','cleaning','equipment','other')),
  category_id          uuid,
  image_document_id    uuid,
  stock_unit_id        uuid NOT NULL,
  purchase_unit_id     uuid NOT NULL,
  consumption_unit_id  uuid NOT NULL,
  purchase_price       numeric(14,4) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0), -- per purchase unit, before GST
  selling_price        numeric(14,2) CHECK (selling_price IS NULL OR selling_price >= 0), -- per stock unit, incl. GST
  min_stock            numeric(18,4) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),      -- all stock levels in stock unit
  max_stock            numeric(18,4) CHECK (max_stock IS NULL OR max_stock >= 0),
  reorder_level        numeric(18,4) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  reorder_qty          numeric(18,4) CHECK (reorder_qty IS NULL OR reorder_qty > 0),
  gst_rate             numeric(5,2) NOT NULL DEFAULT 0 CHECK (gst_rate BETWEEN 0 AND 100),
  hsn_code             text CHECK (hsn_code IS NULL OR hsn_code ~ '^[0-9]{4,8}$'),
  track_batches        boolean NOT NULL DEFAULT false,
  track_expiry         boolean NOT NULL DEFAULT false,
  shelf_life_days      int CHECK (shelf_life_days IS NULL OR shelf_life_days > 0),
  is_sellable          boolean NOT NULL DEFAULT false, -- sold at outlets (has a selling price)
  is_orderable         boolean NOT NULL DEFAULT true,  -- franchisees may order it from Head Office
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by           uuid REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sku),
  UNIQUE (tenant_id, id),
  CHECK (max_stock IS NULL OR max_stock >= min_stock),
  CHECK (NOT is_sellable OR selling_price IS NOT NULL),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES product_categories (tenant_id, id),
  FOREIGN KEY (tenant_id, image_document_id) REFERENCES documents (tenant_id, id),
  FOREIGN KEY (tenant_id, stock_unit_id) REFERENCES units (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_unit_id) REFERENCES units (tenant_id, id),
  FOREIGN KEY (tenant_id, consumption_unit_id) REFERENCES units (tenant_id, id)
);
CREATE UNIQUE INDEX products_barcode ON products (tenant_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX products_search ON products (tenant_id, brand_id, product_type, status);

-- How many STOCK units are in one of this unit, for this product (e.g. 1 box = 100 pcs, 1 bag = 25000 g).
-- Every purchase/consumption unit that differs from the stock unit has a row here.
CREATE TABLE product_units (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  product_id  uuid NOT NULL,
  unit_id     uuid NOT NULL,
  factor      numeric(20,8) NOT NULL CHECK (factor > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, unit_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id)
);

-- ---------- vendors ----------
CREATE TABLE vendors (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id),
  code                  text NOT NULL,
  name                  text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  business_name         text,
  contact_person        text,
  mobile                text CHECK (mobile IS NULL OR mobile ~ '^\+?[0-9]{10,15}$'),
  whatsapp              text CHECK (whatsapp IS NULL OR whatsapp ~ '^\+?[0-9]{10,15}$'),
  email                 text CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  address               text,
  state                 text,
  city                  text,
  pincode               text CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$'),
  gstin                 text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  pan                   text CHECK (pan IS NULL OR pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  bank_name             text,
  bank_account_no       text CHECK (bank_account_no IS NULL OR bank_account_no ~ '^[0-9]{6,20}$'),
  bank_ifsc             text CHECK (bank_ifsc IS NULL OR bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  upi_id                text CHECK (upi_id IS NULL OR upi_id ~ '^[A-Za-z0-9._-]{2,}@[A-Za-z]{2,}$'),
  category              text,
  payment_terms_days    int NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  credit_limit          numeric(14,2) CHECK (credit_limit IS NULL OR credit_limit >= 0),
  opening_balance       numeric(14,2) NOT NULL DEFAULT 0, -- positive = we owe the vendor
  opening_balance_date  date,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','blocked')),
  notes                 text NOT NULL DEFAULT '',
  created_by            uuid REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX vendors_gstin ON vendors (tenant_id, gstin) WHERE gstin IS NOT NULL;

CREATE TABLE vendor_products (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  vendor_id       uuid NOT NULL,
  product_id      uuid NOT NULL,
  unit_id         uuid NOT NULL, -- unit the vendor sells in
  price           numeric(14,4) NOT NULL CHECK (price >= 0), -- per unit, before GST
  vendor_sku      text,
  min_order_qty   numeric(18,4) CHECK (min_order_qty IS NULL OR min_order_qty > 0),
  lead_time_days  int CHECK (lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 365),
  is_preferred    boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, vendor_id, product_id, unit_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id)
);
CREATE UNIQUE INDEX vendor_products_one_preferred ON vendor_products (tenant_id, product_id)
  WHERE is_preferred AND status = 'active';

-- Price history for supplier comparison; written automatically, never edited.
CREATE TABLE vendor_price_history (
  id                 bigserial PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  vendor_product_id  uuid NOT NULL REFERENCES vendor_products(id),
  price              numeric(14,4) NOT NULL,
  unit_id            uuid NOT NULL,
  changed_by         uuid,
  changed_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vendor_price_history_vp ON vendor_price_history (vendor_product_id, changed_at DESC);

CREATE FUNCTION record_vendor_price() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.price IS DISTINCT FROM OLD.price OR NEW.unit_id IS DISTINCT FROM OLD.unit_id THEN
    INSERT INTO vendor_price_history (tenant_id, vendor_product_id, price, unit_id, changed_by)
    VALUES (NEW.tenant_id, NEW.id, NEW.price, NEW.unit_id, current_app_user_id());
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER vendor_products_price AFTER INSERT OR UPDATE ON vendor_products
  FOR EACH ROW EXECUTE FUNCTION record_vendor_price();

-- ---------- warehouses and bins ----------
CREATE TABLE warehouses (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  brand_id         uuid, -- null = serves every brand of the tenant
  code             text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name             text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  address          text,
  state            text,
  city             text,
  pincode          text CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$'),
  gstin            text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  phone            text CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{10,15}$'),
  manager_user_id  uuid,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands (tenant_id, id),
  FOREIGN KEY (tenant_id, manager_user_id) REFERENCES memberships (tenant_id, user_id)
);

CREATE TABLE warehouse_bins (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  warehouse_id  uuid NOT NULL,
  code          text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  description   text NOT NULL DEFAULT '',
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, warehouse_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id)
);

-- ---------- outlets ----------
CREATE TABLE outlets (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  brand_id             uuid NOT NULL,
  code                 text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name                 text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  outlet_type          text NOT NULL DEFAULT 'cart' CHECK (outlet_type IN ('cart','kiosk','store','restaurant','cloud_kitchen','other')),
  ownership            text NOT NULL DEFAULT 'franchise' CHECK (ownership IN ('franchise','company')),
  franchise_owner_id   uuid, -- a member of this tenant (normally with the Franchise Owner role)
  supply_warehouse_id  uuid, -- default warehouse that supplies this outlet
  address              text,
  locality             text,
  state                text,
  city                 text,
  pincode              text CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$'),
  gstin                text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  phone                text CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{10,15}$'),
  opened_on            date,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','closed')),
  created_by           uuid REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands (tenant_id, id),
  FOREIGN KEY (tenant_id, franchise_owner_id) REFERENCES memberships (tenant_id, user_id),
  FOREIGN KEY (tenant_id, supply_warehouse_id) REFERENCES warehouses (tenant_id, id),
  CHECK (ownership = 'franchise' OR franchise_owner_id IS NULL)
);
CREATE INDEX outlets_owner ON outlets (tenant_id, franchise_owner_id);

-- ---------- grants, RLS, audit ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_sequences','units','product_categories','documents','products','product_units',
                           'vendors','vendor_products','warehouses','warehouse_bins','outlets'] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO erp_app, erp_platform', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_rows ON %I TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('CREATE POLICY platform_all ON %I TO erp_platform USING (true) WITH CHECK (true)', t);
  END LOOP;
  -- write-once tables
  FOREACH t IN ARRAY ARRAY['document_blobs','vendor_price_history'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_rows ON %I TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('CREATE POLICY platform_all ON %I TO erp_platform USING (true) WITH CHECK (true)', t);
  END LOOP;
  -- audited tables with updated_at
  FOREACH t IN ARRAY ARRAY['units','product_categories','documents','products','product_units',
                           'vendors','vendor_products','warehouses','warehouse_bins','outlets'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_updated BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON document_blobs TO erp_app, erp_platform;
GRANT SELECT ON vendor_price_history TO erp_app, erp_platform;
GRANT USAGE ON SEQUENCE vendor_price_history_id_seq TO erp_app, erp_platform;
GRANT EXECUTE ON FUNCTION next_number(text, text, int), seed_default_units(uuid) TO erp_app, erp_platform;
