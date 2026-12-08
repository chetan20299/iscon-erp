-- Phase 4: purchasing and payables.
--   purchase_requests → (approval) → purchase_orders → (approval, 1 or 2 levels) → goods_receipts (+ quality check)
--   → stock (stock_post, movement type 'grn') → purchase_invoices (vendor bills) → vendor_payments + payment_allocations
--   vendor_notes: debit notes (we claim back: returns, short supply, rate difference) and credit notes from the vendor.
-- Money rules live in the database:
--   * one bill per vendor + invoice number + financial year (partial unique index, cancelled bills excluded)
--   * allocations are insert-only and go through allocate_to_invoice(): never more than the bill's outstanding
--     amount or the payment's unallocated amount; a reversal is a negative row pointing at the original
--   * a bounced / reversed payment automatically reverses its allocations (set_payment_status)
--   * the vendor ledger is a VIEW over the documents, so it can never drift from them
-- Nothing is deleted: erp_app has no DELETE grant. Status changes use column-level UPDATE grants only.

-- ---------- settings ----------
CREATE TABLE purchase_settings (
  tenant_id                 uuid PRIMARY KEY REFERENCES tenants(id),
  po_second_approval_above  numeric(14,2) NOT NULL DEFAULT 50000 CHECK (po_second_approval_above >= 0),
  payment_approval_above    numeric(14,2) NOT NULL DEFAULT 25000 CHECK (payment_approval_above >= 0),
  reminder_before_days      int NOT NULL DEFAULT 3 CHECK (reminder_before_days BETWEEN 0 AND 30),
  overdue_repeat_days       int NOT NULL DEFAULT 7 CHECK (overdue_repeat_days BETWEEN 1 AND 30),
  over_receipt_percent      numeric(5,2) NOT NULL DEFAULT 0 CHECK (over_receipt_percent BETWEEN 0 AND 50),
  updated_at                timestamptz NOT NULL DEFAULT now()
);

-- ---------- stock movements from purchases ----------
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_movement_type_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_movement_type_check CHECK (movement_type IN
  ('opening','stock_in','issue','wastage','transfer','adjustment','count','reversal','grn','purchase_return'));

ALTER TABLE documents DROP CONSTRAINT documents_entity_type_check;
ALTER TABLE documents ADD CONSTRAINT documents_entity_type_check CHECK (entity_type IN
  ('vendor','product','warehouse','outlet','tenant','purchase_invoice','vendor_payment','goods_receipt'));

-- ---------- purchase requests ----------
CREATE TABLE purchase_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  number         text NOT NULL,
  warehouse_id   uuid NOT NULL,
  needed_by      date,
  status         text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','rejected','cancelled','ordered')),
  notes          text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  decision_note  text CHECK (length(decision_note) <= 500),
  idempotency_key uuid NOT NULL,
  requested_by   uuid REFERENCES users(id),
  decided_by     uuid REFERENCES users(id),
  decided_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id)
);
CREATE TABLE purchase_request_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  request_id  uuid NOT NULL,
  product_id  uuid NOT NULL,
  unit_id     uuid NOT NULL,
  qty         numeric(18,4) NOT NULL CHECK (qty > 0),
  vendor_id   uuid,
  est_rate    numeric(14,4) CHECK (est_rate IS NULL OR est_rate >= 0),
  FOREIGN KEY (tenant_id, request_id) REFERENCES purchase_requests (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id)
);
CREATE INDEX purchase_request_lines_req ON purchase_request_lines (request_id);

-- ---------- purchase orders ----------
CREATE TABLE purchase_orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  number            text NOT NULL,
  vendor_id         uuid NOT NULL,
  warehouse_id      uuid NOT NULL,
  request_id        uuid,
  status            text NOT NULL DEFAULT 'pending_approval' CHECK (status IN
                      ('pending_approval','approved','sent','partly_received','received','closed','cancelled','rejected')),
  order_date        date NOT NULL DEFAULT current_date,
  expected_date     date,
  payment_terms_days int NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  tax_type          text NOT NULL DEFAULT 'intra' CHECK (tax_type IN ('intra','inter')),
  subtotal          numeric(14,2) NOT NULL CHECK (subtotal >= 0),
  tax_total         numeric(14,2) NOT NULL CHECK (tax_total >= 0),
  total             numeric(14,2) NOT NULL CHECK (total >= 0),
  approvals_needed  int NOT NULL DEFAULT 1 CHECK (approvals_needed IN (1,2)),
  vendor_ref        text CHECK (length(vendor_ref) <= 60),     -- vendor's confirmation / sales order no.
  confirmed_at      timestamptz,
  notes             text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  status_note       text CHECK (length(status_note) <= 500), -- reason for cancel / close / reject
  idempotency_key   uuid NOT NULL,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, idempotency_key),
  CHECK (total = subtotal + tax_total),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES purchase_requests (tenant_id, id)
);
CREATE INDEX purchase_orders_vendor ON purchase_orders (tenant_id, vendor_id);
CREATE TABLE purchase_order_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  order_id       uuid NOT NULL,
  line_no        int NOT NULL,
  product_id     uuid NOT NULL,
  unit_id        uuid NOT NULL,
  factor         numeric(20,8) NOT NULL CHECK (factor > 0),      -- stock units in one ordered unit (snapshot)
  qty            numeric(18,4) NOT NULL CHECK (qty > 0),
  rate           numeric(14,4) NOT NULL CHECK (rate >= 0),       -- per ordered unit, before GST
  gst_rate       numeric(5,2) NOT NULL CHECK (gst_rate BETWEEN 0 AND 40),
  cancelled_qty  numeric(18,4) NOT NULL DEFAULT 0 CHECK (cancelled_qty >= 0),
  UNIQUE (tenant_id, id), UNIQUE (order_id, line_no),
  CHECK (cancelled_qty <= qty),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_orders (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id)
);

-- Approval decisions for requests, orders and payments. One row per level; the same person cannot decide twice.
CREATE TABLE approvals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  doc_type    text NOT NULL CHECK (doc_type IN ('purchase_request','purchase_order','vendor_payment')),
  doc_id      uuid NOT NULL,
  level       int NOT NULL CHECK (level IN (1,2)),
  decision    text NOT NULL CHECK (decision IN ('approved','rejected')),
  note        text CHECK (length(note) <= 500),
  decided_by  uuid NOT NULL REFERENCES users(id),
  decided_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, doc_type, doc_id, level),
  UNIQUE (tenant_id, doc_type, doc_id, decided_by)
);

-- ---------- goods receipts (GRN) with quality check ----------
CREATE TABLE goods_receipts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  number          text NOT NULL,
  order_id        uuid NOT NULL,
  vendor_id       uuid NOT NULL,
  warehouse_id    uuid NOT NULL,
  received_on     date NOT NULL DEFAULT current_date,
  challan_no      text CHECK (length(challan_no) <= 60),
  vehicle_no      text CHECK (length(vehicle_no) <= 20),
  notes           text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  movement_id     uuid,
  idempotency_key uuid NOT NULL,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_orders (tenant_id, id),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, movement_id) REFERENCES stock_movements (tenant_id, id)
);
CREATE TABLE goods_receipt_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  receipt_id     uuid NOT NULL,
  order_line_id  uuid NOT NULL,
  product_id     uuid NOT NULL,
  received_qty   numeric(18,4) NOT NULL CHECK (received_qty >= 0),  -- in the ordered unit
  accepted_qty   numeric(18,4) NOT NULL CHECK (accepted_qty >= 0),
  rejected_qty   numeric(18,4) NOT NULL CHECK (rejected_qty >= 0),
  reject_reason  text CHECK (length(reject_reason) <= 200),
  batch_no       text,
  expiry_date    date,
  UNIQUE (tenant_id, id),
  CHECK (received_qty = accepted_qty + rejected_qty AND received_qty > 0),
  CHECK (rejected_qty = 0 OR reject_reason IS NOT NULL),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES goods_receipts (tenant_id, id),
  FOREIGN KEY (tenant_id, order_line_id) REFERENCES purchase_order_lines (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX goods_receipt_lines_order_line ON goods_receipt_lines (order_line_id);

-- ---------- vendor bills ----------
CREATE TABLE purchase_invoices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  number             text NOT NULL,                       -- our reference, BILL-00001
  vendor_id          uuid NOT NULL,
  order_id           uuid,
  vendor_invoice_no  text NOT NULL CHECK (length(vendor_invoice_no) BETWEEN 1 AND 40),
  invoice_no_norm    text GENERATED ALWAYS AS (upper(regexp_replace(vendor_invoice_no, '[^A-Za-z0-9]', '', 'g'))) STORED,
  invoice_date       date NOT NULL,
  fiscal_year        int GENERATED ALWAYS AS (
                       CASE WHEN extract(month FROM invoice_date) >= 4 THEN extract(year FROM invoice_date)::int
                            ELSE extract(year FROM invoice_date)::int - 1 END) STORED,   -- Indian FY starts 1 April
  due_date           date NOT NULL,
  tax_type           text NOT NULL CHECK (tax_type IN ('intra','inter')),
  subtotal           numeric(14,2) NOT NULL CHECK (subtotal >= 0),
  cgst               numeric(14,2) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst               numeric(14,2) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst               numeric(14,2) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  other_charges      numeric(14,2) NOT NULL DEFAULT 0 CHECK (other_charges >= 0),   -- freight, loading
  round_off          numeric(6,2) NOT NULL DEFAULT 0 CHECK (round_off BETWEEN -1 AND 1),
  total              numeric(14,2) NOT NULL CHECK (total > 0),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open','disputed','cancelled')),
  status_note        text CHECK (length(status_note) <= 500),
  document_id        uuid,
  notes              text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  idempotency_key    uuid NOT NULL,
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, idempotency_key),
  CHECK (due_date >= invoice_date),
  CHECK (total = subtotal + cgst + sgst + igst + other_charges + round_off),
  CHECK (tax_type = 'intra' AND igst = 0 OR tax_type = 'inter' AND cgst = 0 AND sgst = 0),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_orders (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id)
);
-- Edge case 3: the same vendor bill cannot be entered twice (spacing, dashes and case ignored).
CREATE UNIQUE INDEX purchase_invoices_no_duplicate ON purchase_invoices (tenant_id, vendor_id, invoice_no_norm, fiscal_year)
  WHERE status <> 'cancelled';
CREATE INDEX purchase_invoices_due ON purchase_invoices (tenant_id, due_date) WHERE status <> 'cancelled';
CREATE TABLE purchase_invoice_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  invoice_id    uuid NOT NULL,
  order_line_id uuid,
  product_id    uuid,
  description   text NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  qty           numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_id       uuid,
  rate          numeric(14,4) NOT NULL CHECK (rate >= 0),
  gst_rate      numeric(5,2) NOT NULL CHECK (gst_rate BETWEEN 0 AND 40),
  taxable       numeric(14,2) NOT NULL CHECK (taxable >= 0),
  tax           numeric(14,2) NOT NULL CHECK (tax >= 0),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES purchase_invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, order_line_id) REFERENCES purchase_order_lines (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id)
);
CREATE INDEX purchase_invoice_lines_inv ON purchase_invoice_lines (invoice_id);

-- ---------- payments, notes, allocations ----------
CREATE TABLE vendor_payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  number           text NOT NULL,
  vendor_id        uuid NOT NULL,
  kind             text NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment','refund')),  -- refund = money back from the vendor
  amount           numeric(14,2) NOT NULL CHECK (amount > 0),
  method           text NOT NULL CHECK (method IN ('cash','upi','neft','rtgs','imps','cheque','bank_transfer','other')),
  reference        text CHECK (length(reference) <= 60),    -- UTR / cheque no. / UPI ref
  paid_on          date NOT NULL,
  status           text NOT NULL DEFAULT 'posted' CHECK (status IN ('pending_approval','posted','rejected','bounced','reversed')),
  status_note      text CHECK (length(status_note) <= 500),
  status_at        timestamptz,
  planned_allocations jsonb,                                 -- bills to settle once an approval is given
  proof_document_id uuid,
  notes            text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  idempotency_key  uuid NOT NULL,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, idempotency_key),
  CHECK (method = 'cash' OR kind = 'refund' OR reference IS NOT NULL),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id),
  FOREIGN KEY (tenant_id, proof_document_id) REFERENCES documents (tenant_id, id)
);
-- The same bank reference cannot be recorded twice for a vendor (duplicate payment); a bounced cheque may be re-presented.
CREATE UNIQUE INDEX vendor_payments_no_duplicate_ref ON vendor_payments (tenant_id, vendor_id, method, upper(reference))
  WHERE reference IS NOT NULL AND status IN ('pending_approval','posted');

CREATE TABLE vendor_notes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  number           text NOT NULL,
  vendor_id        uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('debit','credit')),  -- debit: raised by us; credit: issued by the vendor
  amount           numeric(14,2) NOT NULL CHECK (amount > 0),
  note_date        date NOT NULL DEFAULT current_date,
  reason           text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  vendor_note_no   text CHECK (length(vendor_note_no) <= 40),
  invoice_id       uuid,
  receipt_id       uuid,
  movement_id      uuid,                                        -- purchase return stock movement
  status           text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','cancelled')),
  idempotency_key  uuid NOT NULL,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES purchase_invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES goods_receipts (tenant_id, id),
  FOREIGN KEY (tenant_id, movement_id) REFERENCES stock_movements (tenant_id, id)
);

CREATE TABLE payment_allocations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  invoice_id   uuid NOT NULL,
  payment_id   uuid,
  note_id      uuid,
  amount       numeric(14,2) NOT NULL CHECK (amount <> 0),       -- negative = reversal of reverses_id
  reverses_id  uuid UNIQUE,
  reason       text CHECK (length(reason) <= 300),
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((payment_id IS NULL) <> (note_id IS NULL)),
  CHECK ((amount < 0) = (reverses_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES purchase_invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES vendor_payments (tenant_id, id),
  FOREIGN KEY (tenant_id, note_id) REFERENCES vendor_notes (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_id) REFERENCES payment_allocations (tenant_id, id)
);
CREATE INDEX payment_allocations_invoice ON payment_allocations (invoice_id);
CREATE INDEX payment_allocations_payment ON payment_allocations (payment_id);
CREATE INDEX payment_allocations_note ON payment_allocations (note_id);

-- ---------- in-app notifications ----------
CREATE TABLE notifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  audience     text NOT NULL,          -- permission code: everyone holding it sees the notification
  kind         text NOT NULL,          -- vendor_due_upcoming / vendor_due_today / vendor_overdue / approval_needed …
  title        text NOT NULL CHECK (length(title) <= 160),
  body         text NOT NULL DEFAULT '' CHECK (length(body) <= 500),
  link         text CHECK (link ~ '^/[A-Za-z0-9/_?=&.-]*$'),
  dedupe_key   text NOT NULL,          -- e.g. vendor_due:{invoice}:{stage}:{date}: never the same reminder twice
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, dedupe_key), UNIQUE (tenant_id, id)
);
CREATE INDEX notifications_recent ON notifications (tenant_id, created_at DESC);
CREATE TABLE notification_reads (
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  notification_id  uuid NOT NULL,
  user_id          uuid NOT NULL REFERENCES users(id),
  read_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id),
  FOREIGN KEY (tenant_id, notification_id) REFERENCES notifications (tenant_id, id)
);

-- ---------- derived views (security_invoker: RLS of the caller applies) ----------
CREATE VIEW purchase_invoice_balances WITH (security_invoker = true) AS
SELECT i.id AS invoice_id, i.tenant_id, i.vendor_id, i.total,
       coalesce(sum(a.amount), 0)::numeric(14,2) AS settled,
       (CASE WHEN i.status = 'cancelled' THEN 0 ELSE i.total - coalesce(sum(a.amount), 0) END)::numeric(14,2) AS outstanding
FROM purchase_invoices i LEFT JOIN payment_allocations a ON a.invoice_id = i.id
GROUP BY i.id;

CREATE VIEW vendor_payment_balances WITH (security_invoker = true) AS
SELECT p.id AS payment_id, p.tenant_id, p.vendor_id, p.amount,
       coalesce(sum(a.amount), 0)::numeric(14,2) AS allocated,
       (CASE WHEN p.status = 'posted' AND p.kind = 'payment' THEN p.amount - coalesce(sum(a.amount), 0) ELSE 0 END)::numeric(14,2) AS unallocated
FROM vendor_payments p LEFT JOIN payment_allocations a ON a.payment_id = p.id
GROUP BY p.id;

-- Vendor statement. amount > 0 increases what we owe (credit), < 0 reduces it (debit).
CREATE VIEW vendor_ledger WITH (security_invoker = true) AS
SELECT v.tenant_id, v.id AS vendor_id, coalesce(v.opening_balance_date, v.created_at::date) AS entry_date,
       v.created_at AS entry_at, 'opening'::text AS entry_type, NULL::uuid AS doc_id, 'Opening balance'::text AS doc_no,
       v.opening_balance AS amount
FROM vendors v WHERE v.opening_balance <> 0
UNION ALL
SELECT i.tenant_id, i.vendor_id, i.invoice_date, i.created_at, 'bill', i.id, i.number || ' · ' || i.vendor_invoice_no, i.total
FROM purchase_invoices i WHERE i.status <> 'cancelled'
UNION ALL
SELECT p.tenant_id, p.vendor_id, p.paid_on, p.created_at, p.kind, p.id, p.number,
       CASE WHEN p.kind = 'payment' THEN -p.amount ELSE p.amount END
FROM vendor_payments p WHERE p.status IN ('posted','bounced','reversed')
UNION ALL
SELECT p.tenant_id, p.vendor_id, p.status_at::date, p.status_at, p.status, p.id, p.number || ' ' || p.status,
       CASE WHEN p.kind = 'payment' THEN p.amount ELSE -p.amount END
FROM vendor_payments p WHERE p.status IN ('bounced','reversed')
UNION ALL
SELECT n.tenant_id, n.vendor_id, n.note_date, n.created_at, n.kind || '_note', n.id, n.number, -n.amount
FROM vendor_notes n WHERE n.status = 'posted';

-- ---------- money functions ----------
-- Allocate (part of) a payment or note to a bill. Locks both rows, so two people settling the same bill at once
-- can never over-settle it.
CREATE FUNCTION allocate_to_invoice(p_invoice uuid, p_payment uuid, p_note uuid, p_amount numeric, p_reason text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  t uuid := current_tenant_id();
  inv purchase_invoices%ROWTYPE;
  src_vendor uuid; src_ok boolean; src_left numeric; inv_left numeric; new_id uuid;
BEGIN
  IF t IS NULL THEN RAISE EXCEPTION 'NO_TENANT'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'ALLOCATION_AMOUNT' USING ERRCODE = 'P0001'; END IF;
  IF (p_payment IS NULL) = (p_note IS NULL) THEN RAISE EXCEPTION 'ALLOCATION_SOURCE'; END IF;

  SELECT * INTO inv FROM purchase_invoices WHERE id = p_invoice AND tenant_id = t FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVOICE_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF inv.status = 'cancelled' THEN RAISE EXCEPTION 'INVOICE_CANCELLED' USING ERRCODE = 'P0001'; END IF;

  IF p_payment IS NOT NULL THEN
    SELECT vendor_id, status = 'posted' AND kind = 'payment' INTO src_vendor, src_ok
      FROM vendor_payments WHERE id = p_payment AND tenant_id = t FOR UPDATE;
    SELECT p.amount - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0)
      INTO src_left FROM vendor_payments p WHERE p.id = p_payment;
  ELSE
    SELECT vendor_id, status = 'posted' INTO src_vendor, src_ok FROM vendor_notes WHERE id = p_note AND tenant_id = t FOR UPDATE;
    SELECT n.amount - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.note_id = n.id), 0)
      INTO src_left FROM vendor_notes n WHERE n.id = p_note;
  END IF;
  IF src_vendor IS NULL THEN RAISE EXCEPTION 'SOURCE_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF NOT src_ok THEN RAISE EXCEPTION 'SOURCE_NOT_POSTED' USING ERRCODE = 'P0001'; END IF;
  IF src_vendor <> inv.vendor_id THEN RAISE EXCEPTION 'VENDOR_MISMATCH' USING ERRCODE = 'P0001'; END IF;

  SELECT inv.total - coalesce(sum(amount), 0) INTO inv_left FROM payment_allocations WHERE invoice_id = p_invoice;
  IF p_amount > inv_left THEN
    RAISE EXCEPTION 'OVER_ALLOCATION_INVOICE' USING ERRCODE = 'P0001', DETAIL = 'outstanding=' || inv_left;
  END IF;
  IF p_amount > src_left THEN
    RAISE EXCEPTION 'OVER_ALLOCATION_SOURCE' USING ERRCODE = 'P0001', DETAIL = 'available=' || src_left;
  END IF;

  INSERT INTO payment_allocations (tenant_id, invoice_id, payment_id, note_id, amount, reason, created_by)
  VALUES (t, p_invoice, p_payment, p_note, round(p_amount, 2), p_reason, current_app_user_id())
  RETURNING id INTO new_id;
  RETURN new_id;
END
$$;

-- Undo one allocation (edge case 15: payment put on the wrong bill). The history keeps both rows.
CREATE FUNCTION reverse_allocation(p_allocation uuid, p_reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid := current_tenant_id(); a payment_allocations%ROWTYPE; new_id uuid;
BEGIN
  SELECT * INTO a FROM payment_allocations WHERE id = p_allocation AND tenant_id = t FOR UPDATE;
  IF NOT FOUND OR a.amount < 0 THEN RAISE EXCEPTION 'ALLOCATION_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM payment_allocations WHERE reverses_id = a.id) THEN
    RAISE EXCEPTION 'ALLOCATION_ALREADY_REVERSED' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO payment_allocations (tenant_id, invoice_id, payment_id, note_id, amount, reverses_id, reason, created_by)
  VALUES (t, a.invoice_id, a.payment_id, a.note_id, -a.amount, a.id, p_reason, current_app_user_id())
  RETURNING id INTO new_id;
  RETURN new_id;
END
$$;

-- Bounced cheque / reversed payment / approval decision. A payment leaving 'posted' takes its allocations with it.
CREATE FUNCTION set_payment_status(p_payment uuid, p_status text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid := current_tenant_id(); cur text; a record;
BEGIN
  SELECT status INTO cur FROM vendor_payments WHERE id = p_payment AND tenant_id = t FOR UPDATE;
  IF cur IS NULL THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF NOT ((cur = 'pending_approval' AND p_status IN ('posted','rejected'))
       OR (cur = 'posted' AND p_status IN ('bounced','reversed'))) THEN
    RAISE EXCEPTION 'PAYMENT_STATUS_CHANGE' USING ERRCODE = 'P0001', DETAIL = cur || '->' || p_status;
  END IF;
  IF p_status IN ('bounced','reversed') THEN
    FOR a IN SELECT x.id, x.invoice_id, x.amount FROM payment_allocations x
             WHERE x.payment_id = p_payment AND x.amount > 0
               AND NOT EXISTS (SELECT 1 FROM payment_allocations r WHERE r.reverses_id = x.id) LOOP
      INSERT INTO payment_allocations (tenant_id, invoice_id, payment_id, amount, reverses_id, reason, created_by)
      VALUES (t, a.invoice_id, p_payment, -a.amount, a.id, 'Payment ' || p_status, current_app_user_id());
    END LOOP;
  END IF;
  UPDATE vendor_payments SET status = p_status, status_note = p_note, status_at = now() WHERE id = p_payment;
END
$$;

-- Payment reminders for every business (called by the scheduled job as erp_platform). Dedupe key = invoice + stage
-- + date, so running it twice a day, or after a crash, never sends the same reminder twice.
CREATE FUNCTION generate_payment_reminders(p_today date DEFAULT current_date) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE r record; stage text; title text; n int := 0; c int;
BEGIN
  FOR r IN
    SELECT i.tenant_id, i.id, i.number, i.vendor_invoice_no, i.due_date, v.name AS vendor, b.outstanding,
           coalesce(s.reminder_before_days, 3) AS before_days, coalesce(s.overdue_repeat_days, 7) AS repeat_days
    FROM purchase_invoices i
    JOIN purchase_invoice_balances b ON b.invoice_id = i.id
    JOIN vendors v ON v.id = i.vendor_id
    JOIN tenants tn ON tn.id = i.tenant_id AND tn.status = 'active'
    LEFT JOIN purchase_settings s ON s.tenant_id = i.tenant_id
    WHERE i.status = 'open' AND b.outstanding > 0
  LOOP
    stage := CASE
      WHEN r.due_date - p_today = r.before_days AND r.before_days > 0 THEN 'upcoming'
      WHEN r.due_date = p_today THEN 'due_today'
      WHEN p_today > r.due_date AND (p_today - r.due_date = 1 OR (p_today - r.due_date) % r.repeat_days = 0) THEN 'overdue'
    END;
    CONTINUE WHEN stage IS NULL;
    title := CASE stage
      WHEN 'upcoming' THEN 'Due in ' || r.before_days || ' days: ' || r.vendor
      WHEN 'due_today' THEN 'Due today: ' || r.vendor
      ELSE 'Overdue ' || (p_today - r.due_date) || ' days: ' || r.vendor END;
    INSERT INTO notifications (tenant_id, audience, kind, title, body, link, dedupe_key)
    VALUES (r.tenant_id, 'payments.view', 'vendor_' || stage, title,
            'Bill ' || r.vendor_invoice_no || ' (' || r.number || ') · ₹' || to_char(r.outstanding, 'FM99,99,99,990.00')
              || ' pending · due ' || to_char(r.due_date, 'DD Mon'),
            '/purchases/bills/' || r.id, 'vendor_due:' || r.id || ':' || stage || ':' || p_today)
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING;
    GET DIAGNOSTICS c = ROW_COUNT; n := n + c;
  END LOOP;
  RETURN n;
END
$$;

-- ---------- new permissions for existing roles ----------
UPDATE roles SET permissions = array_append(permissions, 'payments.view')
WHERE code = 'warehouse_manager' AND NOT 'payments.view' = ANY(permissions);

-- ---------- grants, RLS, audit ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_settings','purchase_requests','purchase_request_lines','purchase_orders','purchase_order_lines',
    'approvals','goods_receipts','goods_receipt_lines','purchase_invoices','purchase_invoice_lines','vendor_payments','vendor_notes',
    'payment_allocations','notifications','notification_reads'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_rows ON %I TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('CREATE POLICY platform_all ON %I TO erp_platform USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT ON %I TO erp_app, erp_platform', t);
  END LOOP;
END $$;
GRANT SELECT ON purchase_invoice_balances, vendor_payment_balances, vendor_ledger TO erp_app, erp_platform;

GRANT INSERT ON purchase_settings, purchase_requests, purchase_request_lines, purchase_orders, purchase_order_lines, approvals,
  goods_receipts, goods_receipt_lines, purchase_invoices, purchase_invoice_lines, vendor_payments, vendor_notes,
  notifications, notification_reads TO erp_app;
-- Status changes only; amounts, vendors and lines are fixed once saved.
GRANT UPDATE (po_second_approval_above, payment_approval_above, reminder_before_days, overdue_repeat_days, over_receipt_percent, updated_at)
  ON purchase_settings TO erp_app;
GRANT UPDATE (status, decision_note, decided_by, decided_at, updated_at) ON purchase_requests TO erp_app;
GRANT UPDATE (status, status_note, vendor_ref, confirmed_at, updated_at) ON purchase_orders TO erp_app;
GRANT UPDATE (cancelled_qty) ON purchase_order_lines TO erp_app;
GRANT UPDATE (status, status_note, document_id, updated_at) ON purchase_invoices TO erp_app;
GRANT UPDATE (proof_document_id) ON vendor_payments TO erp_app;
GRANT UPDATE (status) ON vendor_notes TO erp_app;
-- payment_allocations: no direct INSERT; only through the functions below.
GRANT EXECUTE ON FUNCTION allocate_to_invoice(uuid, uuid, uuid, numeric, text), reverse_allocation(uuid, text),
  set_payment_status(uuid, text, text) TO erp_app;
REVOKE EXECUTE ON FUNCTION allocate_to_invoice(uuid, uuid, uuid, numeric, text), reverse_allocation(uuid, text),
  set_payment_status(uuid, text, text), generate_payment_reminders(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION generate_payment_reminders(date) TO erp_platform;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_settings','purchase_requests','purchase_orders','purchase_order_lines','goods_receipts',
    'purchase_invoices','vendor_payments','vendor_notes','payment_allocations','approvals'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t || '_audit', t);
  END LOOP;
END $$;
CREATE TRIGGER purchase_requests_updated BEFORE UPDATE ON purchase_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER purchase_orders_updated BEFORE UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER purchase_invoices_updated BEFORE UPDATE ON purchase_invoices FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Every existing business gets default purchase settings; new ones get them on first save (INSERT … ON CONFLICT).
INSERT INTO purchase_settings (tenant_id) SELECT id FROM tenants ON CONFLICT DO NOTHING;
