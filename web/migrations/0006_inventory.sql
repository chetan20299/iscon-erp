-- Phase 3: inventory ledger.
--   stock_movements : one business event (stock in, wastage, transfer, count…), immutable, idempotent
--   stock_ledger    : append-only lines, one per product/location/batch change, in the product's stock unit
--   stock_balances  : current quantity + weighted-average cost per product per location (only stock_post() writes it)
--   stock_batches / stock_batch_balances : batch number + expiry, picked first-expiry-first-out (FEFO)
-- Nothing here is ever updated or deleted by the app. Mistakes are corrected with a reversal movement.

-- ---------- locations: a warehouse or an outlet ----------
-- One location_id column keeps queries simple; generated columns give it real foreign keys.

CREATE TABLE stock_batches (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  product_id   uuid NOT NULL,
  batch_no     text NOT NULL CHECK (batch_no ~ '^[A-Za-z0-9][A-Za-z0-9/_.-]{0,39}$'),
  mfg_date     date,
  expiry_date  date,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, product_id, batch_no),
  UNIQUE (tenant_id, id),
  CHECK (expiry_date IS NULL OR mfg_date IS NULL OR expiry_date >= mfg_date),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);

CREATE TABLE stock_movements (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id),
  number                text NOT NULL,
  movement_type         text NOT NULL CHECK (movement_type IN
                          ('opening','stock_in','issue','wastage','transfer','adjustment','count','reversal')),
  from_type             text CHECK (from_type IN ('warehouse','outlet')),
  from_id               uuid,
  to_type               text CHECK (to_type IN ('warehouse','outlet')),
  to_id                 uuid,
  reason                text,
  reference             text CHECK (reference IS NULL OR length(reference) <= 60),
  notes                 text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  idempotency_key       uuid NOT NULL,
  reverses_movement_id  uuid,
  created_by            uuid REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, id),
  CHECK ((from_type IS NULL) = (from_id IS NULL) AND (to_type IS NULL) = (to_id IS NULL)),
  CHECK (from_id IS NOT NULL OR to_id IS NOT NULL),
  CHECK (movement_type <> 'transfer' OR (from_id IS NOT NULL AND to_id IS NOT NULL AND from_id <> to_id)),
  CHECK ((movement_type = 'reversal') = (reverses_movement_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, reverses_movement_id) REFERENCES stock_movements (tenant_id, id)
);
-- A movement can be reversed once.
CREATE UNIQUE INDEX stock_movements_reversed_once ON stock_movements (tenant_id, reverses_movement_id) WHERE reverses_movement_id IS NOT NULL;
CREATE INDEX stock_movements_recent ON stock_movements (tenant_id, created_at DESC);

CREATE TABLE stock_balances (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  product_id     uuid NOT NULL,
  location_type  text NOT NULL CHECK (location_type IN ('warehouse','outlet')),
  location_id    uuid NOT NULL,
  warehouse_id   uuid GENERATED ALWAYS AS (CASE WHEN location_type = 'warehouse' THEN location_id END) STORED,
  outlet_id      uuid GENERATED ALWAYS AS (CASE WHEN location_type = 'outlet' THEN location_id END) STORED,
  qty            numeric(18,4) NOT NULL DEFAULT 0 CHECK (qty >= 0),          -- never negative
  avg_cost       numeric(14,4) NOT NULL DEFAULT 0 CHECK (avg_cost >= 0),     -- per stock unit, ex-GST
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, product_id, location_type, location_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id)
);
CREATE INDEX stock_balances_location ON stock_balances (tenant_id, location_type, location_id);

CREATE TABLE stock_batch_balances (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  batch_id       uuid NOT NULL,
  location_type  text NOT NULL CHECK (location_type IN ('warehouse','outlet')),
  location_id    uuid NOT NULL,
  qty            numeric(18,4) NOT NULL DEFAULT 0 CHECK (qty >= 0),
  PRIMARY KEY (tenant_id, batch_id, location_type, location_id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES stock_batches (tenant_id, id)
);

CREATE TABLE stock_ledger (
  id               bigserial PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  movement_id      uuid NOT NULL,
  product_id       uuid NOT NULL,
  location_type    text NOT NULL CHECK (location_type IN ('warehouse','outlet')),
  location_id      uuid NOT NULL,
  warehouse_id     uuid GENERATED ALWAYS AS (CASE WHEN location_type = 'warehouse' THEN location_id END) STORED,
  outlet_id        uuid GENERATED ALWAYS AS (CASE WHEN location_type = 'outlet' THEN location_id END) STORED,
  batch_id         uuid,
  qty              numeric(18,4) NOT NULL CHECK (qty <> 0),   -- stock unit; + in, - out
  unit_cost        numeric(14,4) NOT NULL CHECK (unit_cost >= 0),
  value            numeric(16,2) NOT NULL,
  balance_after    numeric(18,4) NOT NULL CHECK (balance_after >= 0),
  entered_qty      numeric(18,4),                             -- what the user typed, in entered_unit_id
  entered_unit_id  uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, movement_id) REFERENCES stock_movements (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES stock_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, entered_unit_id) REFERENCES units (tenant_id, id)
);
CREATE INDEX stock_ledger_card ON stock_ledger (tenant_id, product_id, location_type, location_id, id DESC);
CREATE INDEX stock_ledger_movement ON stock_ledger (movement_id);

-- Physical count record: what was expected vs what was counted (the difference is posted as ledger lines).
CREATE TABLE stock_count_lines (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  movement_id   uuid NOT NULL,
  product_id    uuid NOT NULL,
  expected_qty  numeric(18,4) NOT NULL,
  counted_qty   numeric(18,4) NOT NULL CHECK (counted_qty >= 0),
  unit_cost     numeric(14,4) NOT NULL,
  PRIMARY KEY (movement_id, product_id),
  FOREIGN KEY (tenant_id, movement_id) REFERENCES stock_movements (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);

-- ---------- posting ----------
-- The only way stock changes. Runs as owner so the app role needs no UPDATE right on balances,
-- so it checks the tenant itself. Lines can be added only in the transaction that created the movement.
-- Returns one row per batch touched (one row for products without batches).
CREATE FUNCTION stock_post(p_movement uuid, p_product uuid, p_loc_type text, p_loc uuid, p_qty numeric,
                           p_unit_cost numeric DEFAULT NULL, p_batch uuid DEFAULT NULL,
                           p_entered_qty numeric DEFAULT NULL, p_entered_unit uuid DEFAULT NULL)
RETURNS TABLE (batch_id uuid, qty numeric, unit_cost numeric, balance_after numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
#variable_conflict use_column
DECLARE
  t uuid := current_tenant_id();
  bal stock_balances;
  tracks boolean;
  remaining numeric;
  take numeric;
  b record;
  cost numeric;
  new_qty numeric;
BEGIN
  IF t IS NULL THEN RAISE EXCEPTION 'no tenant context'; END IF;
  IF p_qty IS NULL OR p_qty = 0 THEN RAISE EXCEPTION 'quantity must not be zero'; END IF;
  PERFORM 1 FROM stock_movements m WHERE m.id = p_movement AND m.tenant_id = t AND m.created_at = now();
  IF NOT FOUND THEN RAISE EXCEPTION 'movement % is not open in this transaction', p_movement; END IF;
  SELECT p.track_batches INTO tracks FROM products p WHERE p.id = p_product AND p.tenant_id = t;
  IF NOT FOUND THEN RAISE EXCEPTION 'product not found'; END IF;
  IF p_loc_type = 'warehouse' THEN PERFORM 1 FROM warehouses w WHERE w.id = p_loc AND w.tenant_id = t;
  ELSE PERFORM 1 FROM outlets o WHERE o.id = p_loc AND o.tenant_id = t; END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'location not found'; END IF;
  IF p_batch IS NOT NULL THEN
    PERFORM 1 FROM stock_batches sb WHERE sb.id = p_batch AND sb.tenant_id = t AND sb.product_id = p_product;
    IF NOT FOUND THEN RAISE EXCEPTION 'batch not found'; END IF;
  END IF;

  INSERT INTO stock_balances AS s (tenant_id, product_id, location_type, location_id)
  VALUES (t, p_product, p_loc_type, p_loc) ON CONFLICT DO NOTHING;
  SELECT * INTO bal FROM stock_balances s
  WHERE s.tenant_id = t AND s.product_id = p_product AND s.location_type = p_loc_type AND s.location_id = p_loc FOR UPDATE;

  IF p_qty > 0 THEN
    IF tracks AND p_batch IS NULL THEN RAISE EXCEPTION 'BATCH_REQUIRED' USING ERRCODE = 'P0001'; END IF;
    cost := coalesce(p_unit_cost, bal.avg_cost);
    IF cost < 0 THEN RAISE EXCEPTION 'cost must not be negative'; END IF;
    new_qty := bal.qty + p_qty;
    UPDATE stock_balances s SET qty = new_qty,
      avg_cost = round((bal.qty * bal.avg_cost + p_qty * cost) / new_qty, 4), updated_at = now()
    WHERE s.tenant_id = t AND s.product_id = p_product AND s.location_type = p_loc_type AND s.location_id = p_loc;
    IF p_batch IS NOT NULL THEN
      INSERT INTO stock_batch_balances AS x (tenant_id, batch_id, location_type, location_id, qty)
      VALUES (t, p_batch, p_loc_type, p_loc, p_qty)
      ON CONFLICT (tenant_id, batch_id, location_type, location_id) DO UPDATE SET qty = x.qty + EXCLUDED.qty;
    END IF;
    INSERT INTO stock_ledger (tenant_id, movement_id, product_id, location_type, location_id, batch_id, qty, unit_cost, value, balance_after, entered_qty, entered_unit_id)
    VALUES (t, p_movement, p_product, p_loc_type, p_loc, p_batch, p_qty, cost, round(p_qty * cost, 2), new_qty, p_entered_qty, p_entered_unit);
    batch_id := p_batch; qty := p_qty; unit_cost := cost; balance_after := new_qty;
    RETURN NEXT;
    RETURN;
  END IF;

  -- outflow: always at the current average cost
  IF bal.qty + p_qty < 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_STOCK' USING ERRCODE = 'P0001', DETAIL = format('available=%s', bal.qty);
  END IF;
  cost := bal.avg_cost;
  new_qty := bal.qty;
  UPDATE stock_balances s SET qty = bal.qty + p_qty, updated_at = now()
  WHERE s.tenant_id = t AND s.product_id = p_product AND s.location_type = p_loc_type AND s.location_id = p_loc;

  IF NOT tracks AND p_batch IS NULL THEN
    new_qty := bal.qty + p_qty;
    INSERT INTO stock_ledger (tenant_id, movement_id, product_id, location_type, location_id, qty, unit_cost, value, balance_after, entered_qty, entered_unit_id)
    VALUES (t, p_movement, p_product, p_loc_type, p_loc, p_qty, cost, round(p_qty * cost, 2), new_qty, p_entered_qty, p_entered_unit);
    batch_id := NULL; qty := p_qty; unit_cost := cost; balance_after := new_qty;
    RETURN NEXT;
    RETURN;
  END IF;

  -- batch-tracked: take from the named batch, or first-expiry-first-out across batches
  remaining := -p_qty;
  FOR b IN
    SELECT x.batch_id AS id, x.qty FROM stock_batch_balances x JOIN stock_batches sb ON sb.id = x.batch_id
    WHERE x.tenant_id = t AND x.location_type = p_loc_type AND x.location_id = p_loc AND sb.product_id = p_product
      AND x.qty > 0 AND (p_batch IS NULL OR x.batch_id = p_batch)
    ORDER BY sb.expiry_date NULLS LAST, sb.created_at
    FOR UPDATE OF x
  LOOP
    EXIT WHEN remaining <= 0;
    take := least(remaining, b.qty);
    UPDATE stock_batch_balances x SET qty = x.qty - take
    WHERE x.tenant_id = t AND x.batch_id = b.id AND x.location_type = p_loc_type AND x.location_id = p_loc;
    new_qty := new_qty - take;
    remaining := remaining - take;
    INSERT INTO stock_ledger (tenant_id, movement_id, product_id, location_type, location_id, batch_id, qty, unit_cost, value, balance_after, entered_qty, entered_unit_id)
    VALUES (t, p_movement, p_product, p_loc_type, p_loc, b.id, -take, cost, round(-take * cost, 2), new_qty, p_entered_qty, p_entered_unit);
    batch_id := b.id; qty := -take; unit_cost := cost; balance_after := new_qty;
    RETURN NEXT;
  END LOOP;
  IF remaining > 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_BATCH_STOCK' USING ERRCODE = 'P0001', DETAIL = format('missing=%s', remaining);
  END IF;
END
$$;

-- The stock unit cannot change once stock has moved: every ledger quantity is in that unit.
CREATE FUNCTION lock_stock_unit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NEW.stock_unit_id IS DISTINCT FROM OLD.stock_unit_id
     AND EXISTS (SELECT 1 FROM stock_ledger l WHERE l.tenant_id = OLD.tenant_id AND l.product_id = OLD.id) THEN
    RAISE EXCEPTION 'STOCK_UNIT_LOCKED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER products_lock_stock_unit BEFORE UPDATE OF stock_unit_id ON products FOR EACH ROW EXECUTE FUNCTION lock_stock_unit();

-- ---------- new permission: record wastage at your own location ----------
UPDATE roles SET permissions = array_append(permissions, 'inventory.wastage')
WHERE code IN ('warehouse_manager', 'franchise_owner', 'outlet_manager', 'cart_operator') AND NOT 'inventory.wastage' = ANY(permissions);

-- ---------- grants, RLS, audit ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_batches','stock_movements','stock_balances','stock_batch_balances','stock_ledger','stock_count_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_rows ON %I TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('CREATE POLICY platform_all ON %I TO erp_platform USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT ON %I TO erp_app, erp_platform', t);
  END LOOP;
END $$;
-- Insert-only for the app; balances and ledger lines are written by stock_post() alone.
GRANT INSERT ON stock_batches, stock_movements, stock_count_lines TO erp_app;
GRANT EXECUTE ON FUNCTION stock_post(uuid, uuid, text, uuid, numeric, numeric, uuid, numeric, uuid) TO erp_app;
REVOKE EXECUTE ON FUNCTION stock_post(uuid, uuid, text, uuid, numeric, numeric, uuid, numeric, uuid) FROM PUBLIC;
CREATE TRIGGER stock_movements_audit AFTER INSERT OR UPDATE OR DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER stock_batches_audit AFTER INSERT OR UPDATE OR DELETE ON stock_batches FOR EACH ROW EXECUTE FUNCTION audit_row_change();
