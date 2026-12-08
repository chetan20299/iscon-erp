-- Phase 5: franchise ordering → approval → dispatch → receipt → franchise invoice → franchise payment.
-- Same money rules as Phase 4: insert-only history, settlements only through functions, status columns are the only updates.

-- ---------- Phase 4 fix: vendor payables are head-office data ----------
-- Franchise owners had payments.view, which opened vendor bills, payments, ledgers and vendor due reminders.
-- They see their own dues through orders.place (Phase 5 screens) instead.
UPDATE roles SET permissions = array_remove(permissions, 'payments.view') WHERE code = 'franchise_owner';

-- ---------- prices, credit and settings ----------
ALTER TABLE products ADD COLUMN franchise_price numeric(14,4) CHECK (franchise_price IS NULL OR franchise_price >= 0); -- per stock unit, before GST
ALTER TABLE outlets ADD COLUMN credit_limit numeric(14,2) CHECK (credit_limit IS NULL OR credit_limit >= 0),
                    ADD COLUMN payment_terms_days int NOT NULL DEFAULT 7 CHECK (payment_terms_days BETWEEN 0 AND 120);
ALTER TABLE purchase_settings
  ADD COLUMN franchise_markup_percent numeric(5,2) NOT NULL DEFAULT 10 CHECK (franchise_markup_percent BETWEEN 0 AND 200),
  ADD COLUMN order_auto_approve_below numeric(14,2) NOT NULL DEFAULT 0 CHECK (order_auto_approve_below >= 0); -- 0 = every order is approved by a person
GRANT UPDATE (franchise_markup_percent, order_auto_approve_below) ON purchase_settings TO erp_app;

ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_movement_type_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_movement_type_check CHECK (movement_type IN
  ('opening','stock_in','issue','wastage','transfer','adjustment','count','reversal','grn','purchase_return','dispatch','order_receipt'));
ALTER TABLE documents DROP CONSTRAINT documents_entity_type_check;
ALTER TABLE documents ADD CONSTRAINT documents_entity_type_check CHECK (entity_type IN
  ('vendor','product','warehouse','outlet','tenant','purchase_invoice','vendor_payment','goods_receipt','franchise_payment'));

-- Notifications for one outlet are seen only by people whose scope includes that outlet.
ALTER TABLE notifications ADD COLUMN outlet_id uuid,
  ADD CONSTRAINT notifications_outlet_fk FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id);

-- ---------- franchise orders ----------
CREATE TABLE franchise_orders (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  number             text NOT NULL,
  outlet_id          uuid NOT NULL,
  warehouse_id       uuid NOT NULL,                 -- supplying warehouse
  status             text NOT NULL DEFAULT 'submitted' CHECK (status IN
                       ('submitted','approved','rejected','cancelled','dispatched','received')),
  needed_by          date,
  tax_type           text NOT NULL CHECK (tax_type IN ('intra','inter')),
  subtotal           numeric(14,2) NOT NULL CHECK (subtotal >= 0),   -- as ordered; the invoice has the final figures
  tax_total          numeric(14,2) NOT NULL CHECK (tax_total >= 0),
  total              numeric(14,2) NOT NULL CHECK (total >= 0),
  notes              text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  decision_note      text CHECK (length(decision_note) <= 500),
  decided_by         uuid REFERENCES users(id),
  decided_at         timestamptz,
  dispatch_movement_id uuid,
  vehicle_no         text CHECK (length(vehicle_no) <= 20),
  dispatched_by      uuid REFERENCES users(id),
  dispatched_at      timestamptz,
  receipt_movement_id uuid,
  receipt_note       text CHECK (length(receipt_note) <= 500),
  received_by        uuid REFERENCES users(id),
  received_at        timestamptz,
  idempotency_key    uuid NOT NULL,
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (total = subtotal + tax_total),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, idempotency_key), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, dispatch_movement_id) REFERENCES stock_movements (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_movement_id) REFERENCES stock_movements (tenant_id, id)
);
CREATE INDEX franchise_orders_outlet ON franchise_orders (tenant_id, outlet_id, created_at DESC);
CREATE INDEX franchise_orders_status ON franchise_orders (tenant_id, status);

CREATE TABLE franchise_order_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  order_id        uuid NOT NULL,
  line_no         int NOT NULL,
  product_id      uuid NOT NULL,
  unit_id         uuid NOT NULL,
  factor          numeric(20,8) NOT NULL CHECK (factor > 0),   -- stock units in one ordered unit (snapshot)
  qty             numeric(18,4) NOT NULL CHECK (qty > 0),        -- ordered, in unit_id
  rate            numeric(14,4) NOT NULL CHECK (rate >= 0),      -- per ordered unit, before GST (snapshot of the price list)
  gst_rate        numeric(5,2) NOT NULL CHECK (gst_rate BETWEEN 0 AND 40),
  approved_qty    numeric(18,4) CHECK (approved_qty >= 0),
  dispatched_qty  numeric(18,4) CHECK (dispatched_qty >= 0),
  received_qty    numeric(18,4) CHECK (received_qty >= 0),       -- good + damaged
  damaged_qty     numeric(18,4) NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
  receipt_remark  text CHECK (length(receipt_remark) <= 200),
  UNIQUE (tenant_id, order_id, line_no), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES franchise_orders (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id),
  CHECK (approved_qty IS NULL OR approved_qty <= qty),
  CHECK (dispatched_qty IS NULL OR dispatched_qty <= coalesce(approved_qty, qty)),
  CHECK (received_qty IS NULL OR received_qty <= dispatched_qty),
  CHECK (damaged_qty <= coalesce(received_qty, 0))
);

-- ---------- franchise invoices (raised when the outlet confirms receipt) ----------
CREATE TABLE franchise_invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  number          text NOT NULL,                  -- FI-00001
  outlet_id       uuid NOT NULL,
  order_id        uuid NOT NULL,
  invoice_date    date NOT NULL,
  due_date        date NOT NULL,
  tax_type        text NOT NULL CHECK (tax_type IN ('intra','inter')),
  subtotal        numeric(14,2) NOT NULL CHECK (subtotal >= 0),
  cgst            numeric(14,2) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst            numeric(14,2) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst            numeric(14,2) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  total           numeric(14,2) NOT NULL CHECK (total > 0),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','cancelled')),
  status_note     text CHECK (length(status_note) <= 500),
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (due_date >= invoice_date),
  CHECK (total = subtotal + cgst + sgst + igst),
  CHECK (tax_type = 'intra' AND igst = 0 OR tax_type = 'inter' AND cgst = 0 AND sgst = 0),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES franchise_orders (tenant_id, id)
);
CREATE UNIQUE INDEX franchise_invoices_one_per_order ON franchise_invoices (tenant_id, order_id) WHERE status <> 'cancelled';
CREATE INDEX franchise_invoices_outlet ON franchise_invoices (tenant_id, outlet_id, due_date);
CREATE TABLE franchise_invoice_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  invoice_id  uuid NOT NULL,
  product_id  uuid NOT NULL,
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  qty         numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_id     uuid NOT NULL,
  rate        numeric(14,4) NOT NULL CHECK (rate >= 0),
  gst_rate    numeric(5,2) NOT NULL CHECK (gst_rate BETWEEN 0 AND 40),
  taxable     numeric(14,2) NOT NULL CHECK (taxable >= 0),
  tax         numeric(14,2) NOT NULL CHECK (tax >= 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES franchise_invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id)
);

-- ---------- payments from franchisees ----------
-- A franchisee reports a payment (pending); Head Office accounts checks the bank and posts or rejects it.
-- Accounts may also record a payment directly (posted).
CREATE TABLE franchise_payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  number           text NOT NULL,                 -- FP-00001
  outlet_id        uuid NOT NULL,
  amount           numeric(14,2) NOT NULL CHECK (amount > 0),
  method           text NOT NULL CHECK (method IN ('cash','upi','neft','rtgs','imps','cheque','bank_transfer','other')),
  reference        text CHECK (length(reference) <= 60),
  paid_on          date NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','posted','rejected','bounced')),
  status_note      text CHECK (length(status_note) <= 500),
  status_by        uuid REFERENCES users(id),
  status_at        timestamptz,
  proof_document_id uuid,
  notes            text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  idempotency_key  uuid NOT NULL,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (method = 'cash' OR reference IS NOT NULL),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, idempotency_key), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  FOREIGN KEY (tenant_id, proof_document_id) REFERENCES documents (tenant_id, id)
);
CREATE UNIQUE INDEX franchise_payments_no_duplicate_ref ON franchise_payments (tenant_id, method, upper(reference))
  WHERE reference IS NOT NULL AND status IN ('pending','posted');
CREATE INDEX franchise_payments_outlet ON franchise_payments (tenant_id, outlet_id, paid_on DESC);

CREATE TABLE franchise_allocations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  invoice_id   uuid NOT NULL,
  payment_id   uuid NOT NULL,
  amount       numeric(14,2) NOT NULL CHECK (amount <> 0),   -- negative = reversal of reverses_id
  reverses_id  uuid UNIQUE,
  reason       text CHECK (length(reason) <= 300),
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((amount < 0) = (reverses_id IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES franchise_invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES franchise_payments (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_id) REFERENCES franchise_allocations (tenant_id, id)
);
CREATE INDEX franchise_allocations_invoice ON franchise_allocations (invoice_id);
CREATE INDEX franchise_allocations_payment ON franchise_allocations (payment_id);

-- ---------- balances and ledger (views, never stored) ----------
CREATE VIEW franchise_invoice_balances WITH (security_invoker = true) AS
SELECT i.id AS invoice_id, coalesce(sum(a.amount), 0) AS settled,
       CASE WHEN i.status = 'cancelled' THEN 0 ELSE i.total - coalesce(sum(a.amount), 0) END AS outstanding
FROM franchise_invoices i LEFT JOIN franchise_allocations a ON a.invoice_id = i.id GROUP BY i.id;

CREATE VIEW franchise_payment_balances WITH (security_invoker = true) AS
SELECT p.id AS payment_id, coalesce(sum(a.amount), 0) AS allocated,
       CASE WHEN p.status = 'posted' THEN p.amount - coalesce(sum(a.amount), 0) ELSE 0 END AS unallocated
FROM franchise_payments p LEFT JOIN franchise_allocations a ON a.payment_id = p.id GROUP BY p.id;

-- + = the outlet owes Head Office more.
CREATE VIEW outlet_ledger WITH (security_invoker = true) AS
SELECT i.tenant_id, i.outlet_id, i.invoice_date AS entry_date, i.created_at AS entry_at, 'invoice'::text AS entry_type,
       i.id AS doc_id, i.number AS doc_no, i.total AS amount
FROM franchise_invoices i WHERE i.status <> 'cancelled'
UNION ALL
SELECT p.tenant_id, p.outlet_id, p.paid_on, p.created_at, 'payment', p.id, p.number, -p.amount
FROM franchise_payments p WHERE p.status IN ('posted','bounced')
UNION ALL
SELECT p.tenant_id, p.outlet_id, p.status_at::date, p.status_at, 'bounced', p.id, p.number || ' bounced', p.amount
FROM franchise_payments p WHERE p.status = 'bounced';

-- ---------- money functions ----------
CREATE FUNCTION franchise_allocate(p_invoice uuid, p_payment uuid, p_amount numeric, p_reason text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid := current_tenant_id(); inv franchise_invoices%ROWTYPE; pay franchise_payments%ROWTYPE;
        inv_left numeric; pay_left numeric; new_id uuid;
BEGIN
  IF t IS NULL THEN RAISE EXCEPTION 'NO_TENANT'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'ALLOCATION_AMOUNT' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO inv FROM franchise_invoices WHERE id = p_invoice AND tenant_id = t FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVOICE_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF inv.status = 'cancelled' THEN RAISE EXCEPTION 'INVOICE_CANCELLED' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO pay FROM franchise_payments WHERE id = p_payment AND tenant_id = t FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SOURCE_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF pay.status <> 'posted' THEN RAISE EXCEPTION 'SOURCE_NOT_POSTED' USING ERRCODE = 'P0001'; END IF;
  IF pay.outlet_id <> inv.outlet_id THEN RAISE EXCEPTION 'OUTLET_MISMATCH' USING ERRCODE = 'P0001'; END IF;
  SELECT inv.total - coalesce(sum(amount), 0) INTO inv_left FROM franchise_allocations WHERE invoice_id = p_invoice;
  SELECT pay.amount - coalesce(sum(amount), 0) INTO pay_left FROM franchise_allocations WHERE payment_id = p_payment;
  IF p_amount > inv_left THEN RAISE EXCEPTION 'OVER_ALLOCATION_INVOICE' USING ERRCODE = 'P0001', DETAIL = 'outstanding=' || inv_left; END IF;
  IF p_amount > pay_left THEN RAISE EXCEPTION 'OVER_ALLOCATION_SOURCE' USING ERRCODE = 'P0001', DETAIL = 'available=' || pay_left; END IF;
  INSERT INTO franchise_allocations (tenant_id, invoice_id, payment_id, amount, reason, created_by)
  VALUES (t, p_invoice, p_payment, round(p_amount, 2), p_reason, current_app_user_id()) RETURNING id INTO new_id;
  RETURN new_id;
END
$$;

-- Settle a posted payment against the outlet's open invoices, oldest due first. Returns the amount used.
CREATE FUNCTION franchise_auto_allocate(p_payment uuid) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid := current_tenant_id(); pay franchise_payments%ROWTYPE; left_amt numeric; used numeric := 0; r record; take numeric;
BEGIN
  SELECT * INTO pay FROM franchise_payments WHERE id = p_payment AND tenant_id = t FOR UPDATE;
  IF NOT FOUND OR pay.status <> 'posted' THEN RETURN 0; END IF;
  SELECT pay.amount - coalesce(sum(amount), 0) INTO left_amt FROM franchise_allocations WHERE payment_id = p_payment;
  FOR r IN SELECT i.id, b.outstanding FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id
           WHERE i.tenant_id = t AND i.outlet_id = pay.outlet_id AND i.status = 'open' AND b.outstanding > 0
           ORDER BY i.due_date, i.created_at LOOP
    EXIT WHEN left_amt <= 0;
    take := least(left_amt, r.outstanding);
    PERFORM franchise_allocate(r.id, p_payment, take, NULL);
    left_amt := left_amt - take; used := used + take;
  END LOOP;
  RETURN used;
END
$$;

CREATE FUNCTION franchise_reverse_allocation(p_alloc uuid, p_reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid := current_tenant_id(); a franchise_allocations%ROWTYPE; new_id uuid;
BEGIN
  SELECT * INTO a FROM franchise_allocations WHERE id = p_alloc AND tenant_id = t FOR UPDATE;
  IF NOT FOUND OR a.amount < 0 THEN RAISE EXCEPTION 'ALLOCATION_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM franchise_allocations WHERE reverses_id = p_alloc) THEN RAISE EXCEPTION 'ALLOCATION_ALREADY_REVERSED' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO franchise_allocations (tenant_id, invoice_id, payment_id, amount, reverses_id, reason, created_by)
  VALUES (t, a.invoice_id, a.payment_id, -a.amount, a.id, p_reason, current_app_user_id()) RETURNING id INTO new_id;
  RETURN new_id;
END
$$;

-- pending → posted (settles oldest invoices) / rejected; posted → bounced (undoes every settlement).
CREATE FUNCTION set_franchise_payment_status(p_payment uuid, p_status text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid := current_tenant_id(); cur text; a record;
BEGIN
  SELECT status INTO cur FROM franchise_payments WHERE id = p_payment AND tenant_id = t FOR UPDATE;
  IF cur IS NULL THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF NOT ((cur = 'pending' AND p_status IN ('posted','rejected')) OR (cur = 'posted' AND p_status = 'bounced')) THEN
    RAISE EXCEPTION 'PAYMENT_STATUS_CHANGE' USING ERRCODE = 'P0001', DETAIL = cur || '->' || p_status;
  END IF;
  IF p_status = 'bounced' THEN
    FOR a IN SELECT x.id, x.invoice_id, x.amount FROM franchise_allocations x
             WHERE x.payment_id = p_payment AND x.amount > 0 AND NOT EXISTS (SELECT 1 FROM franchise_allocations r WHERE r.reverses_id = x.id) LOOP
      INSERT INTO franchise_allocations (tenant_id, invoice_id, payment_id, amount, reverses_id, reason, created_by)
      VALUES (t, a.invoice_id, p_payment, -a.amount, a.id, 'Payment bounced', current_app_user_id());
    END LOOP;
  END IF;
  UPDATE franchise_payments SET status = p_status, status_note = p_note, status_by = current_app_user_id(), status_at = now() WHERE id = p_payment;
  IF p_status = 'posted' THEN PERFORM franchise_auto_allocate(p_payment); END IF;
END
$$;

-- ---------- grants, RLS, audit ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['franchise_orders','franchise_order_lines','franchise_invoices','franchise_invoice_lines',
    'franchise_payments','franchise_allocations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_rows ON %I TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('CREATE POLICY platform_all ON %I TO erp_platform USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT ON %I TO erp_app, erp_platform', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t || '_audit', t);
  END LOOP;
END $$;
GRANT SELECT ON franchise_invoice_balances, franchise_payment_balances, outlet_ledger TO erp_app, erp_platform;
GRANT INSERT ON franchise_orders, franchise_order_lines, franchise_invoices, franchise_invoice_lines, franchise_payments TO erp_app;
-- Workflow steps only; amounts, outlets and ordered quantities are fixed once saved.
GRANT UPDATE (status, decision_note, decided_by, decided_at, dispatch_movement_id, vehicle_no, dispatched_by, dispatched_at,
              receipt_movement_id, receipt_note, received_by, received_at, updated_at) ON franchise_orders TO erp_app;
GRANT UPDATE (approved_qty, dispatched_qty, received_qty, damaged_qty, receipt_remark) ON franchise_order_lines TO erp_app;
GRANT UPDATE (status, status_note, updated_at) ON franchise_invoices TO erp_app;
GRANT UPDATE (proof_document_id) ON franchise_payments TO erp_app;
GRANT UPDATE (franchise_price) ON products TO erp_app;
REVOKE EXECUTE ON FUNCTION franchise_allocate(uuid, uuid, numeric, text), franchise_auto_allocate(uuid),
  franchise_reverse_allocation(uuid, text), set_franchise_payment_status(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION franchise_allocate(uuid, uuid, numeric, text), franchise_auto_allocate(uuid),
  franchise_reverse_allocation(uuid, text), set_franchise_payment_status(uuid, text, text) TO erp_app;

CREATE TRIGGER franchise_orders_updated BEFORE UPDATE ON franchise_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER franchise_invoices_updated BEFORE UPDATE ON franchise_invoices FOR EACH ROW EXECUTE FUNCTION set_updated_at();
