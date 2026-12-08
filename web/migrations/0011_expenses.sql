-- Phase 7: expenses (outlet, warehouse or head office), approval with maker ≠ checker, recurring templates,
-- monthly budgets per category and location. Feeds the P&L (/reports/pnl).
-- Money rules live in the database:
--   * expenses are insert-only; only status columns change, and only pending → approved / rejected, approved → reversed
--   * rejected and reversed need a note; the person who decides or reverses is never the person who recorded it
--   * an expense may be saved as approved only when it is below the business's auto-approve limit
--   * a recurring template creates at most one expense per month (UNIQUE recurring_id + period)
-- Nothing is deleted: erp_app has no DELETE grant.

-- ---------- bill photos use the documents table ----------
-- Built from the live constraint so entity types added by other Phase 7 migrations are kept.
DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
  WHERE conname = 'documents_entity_type_check' AND conrelid = 'documents'::regclass;
  IF def NOT LIKE '%''expense''%' THEN
    ALTER TABLE documents DROP CONSTRAINT documents_entity_type_check;
    EXECUTE 'ALTER TABLE documents ADD CONSTRAINT documents_entity_type_check ' || replace(def, '])', ', ''expense''::text])');
  END IF;
END $$;

-- ---------- settings ----------
CREATE TABLE expense_settings (
  tenant_id           uuid PRIMARY KEY REFERENCES tenants(id),
  auto_approve_below  numeric(14,2) NOT NULL DEFAULT 0 CHECK (auto_approve_below >= 0), -- 0 = a person approves every expense
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ---------- categories ----------
CREATE TABLE expense_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 60),
  sort_order  int NOT NULL DEFAULT 100,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name), UNIQUE (tenant_id, id)
);

CREATE FUNCTION seed_expense_categories(p_tenant uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  INSERT INTO expense_categories (tenant_id, name, sort_order)
  SELECT p_tenant, n, i FROM unnest(ARRAY['Rent','Salary','Electricity','Gas / LPG','Transport','Repairs','Marketing','Packaging','Misc'])
    WITH ORDINALITY AS c(n, i)
  ON CONFLICT (tenant_id, name) DO NOTHING;
  INSERT INTO expense_settings (tenant_id) VALUES (p_tenant) ON CONFLICT DO NOTHING;
$$;
-- New businesses get the default categories the moment they are created.
CREATE FUNCTION tenants_seed_expenses() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$ BEGIN PERFORM seed_expense_categories(NEW.id); RETURN NEW; END $$;
CREATE TRIGGER tenants_seed_expenses AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_seed_expenses();

-- ---------- recurring templates (rent, salary) ----------
CREATE TABLE recurring_expenses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  name            text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
  location_type   text NOT NULL CHECK (location_type IN ('outlet','warehouse','head_office')),
  outlet_id       uuid,
  warehouse_id    uuid,
  category_id     uuid NOT NULL,
  amount          numeric(14,2) NOT NULL CHECK (amount > 0),
  gst_amount      numeric(14,2) NOT NULL DEFAULT 0 CHECK (gst_amount >= 0 AND gst_amount < amount),
  payment_method  text NOT NULL,
  paid_to         text NOT NULL CHECK (length(trim(paid_to)) BETWEEN 1 AND 120),
  day_of_month    int NOT NULL CHECK (day_of_month BETWEEN 1 AND 28),
  starts_on       date NOT NULL,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','stopped')),
  stopped_by      uuid REFERENCES users(id),
  stopped_at      timestamptz,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((location_type = 'outlet') = (outlet_id IS NOT NULL) AND (location_type = 'warehouse') = (warehouse_id IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES expense_categories (tenant_id, id)
);

-- ---------- expenses ----------
CREATE TABLE expenses (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  number            text NOT NULL,                       -- EXP-00001
  location_type     text NOT NULL CHECK (location_type IN ('outlet','warehouse','head_office')),
  outlet_id         uuid,
  warehouse_id      uuid,
  category_id       uuid NOT NULL,
  expense_date      date NOT NULL,
  amount            numeric(14,2) NOT NULL CHECK (amount > 0),   -- what was paid, GST included
  gst_amount        numeric(14,2) NOT NULL DEFAULT 0 CHECK (gst_amount >= 0 AND gst_amount < amount),
  payment_method    text NOT NULL CHECK (payment_method IN ('upi','neft','rtgs','imps','bank_transfer','cheque','cash','other')),
  paid_to           text NOT NULL CHECK (length(trim(paid_to)) BETWEEN 1 AND 120),
  reference         text CHECK (length(reference) <= 60),
  notes             text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  bill_document_id  uuid,
  recurring_id      uuid,
  period            text CHECK (period ~ '^\d{4}-\d{2}$'),     -- month a recurring expense is for
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','reversed')),
  decision_note     text CHECK (length(decision_note) <= 500),
  decided_by        uuid REFERENCES users(id),                -- NULL on an approved row = approved automatically (below the limit)
  decided_at        timestamptz,
  reversal_note     text CHECK (length(reversal_note) <= 500),
  reversed_by       uuid REFERENCES users(id),
  reversed_at       timestamptz,
  idempotency_key   uuid NOT NULL,
  created_by        uuid REFERENCES users(id),                -- NULL = created from a recurring template
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((location_type = 'outlet') = (outlet_id IS NOT NULL) AND (location_type = 'warehouse') = (warehouse_id IS NOT NULL)),
  CHECK ((recurring_id IS NULL) = (period IS NULL)),
  CHECK (status <> 'rejected' OR decision_note IS NOT NULL),
  CHECK (status <> 'reversed' OR reversal_note IS NOT NULL),
  CHECK (decided_by IS NULL OR created_by IS NULL OR decided_by <> created_by),   -- maker ≠ checker
  CHECK (reversed_by IS NULL OR created_by IS NULL OR reversed_by <> created_by),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, idempotency_key), UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, recurring_id, period),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES expense_categories (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_document_id) REFERENCES documents (tenant_id, id),
  FOREIGN KEY (tenant_id, recurring_id) REFERENCES recurring_expenses (tenant_id, id)
);
CREATE INDEX expenses_date ON expenses (tenant_id, expense_date);
CREATE INDEX expenses_pending ON expenses (tenant_id, created_at) WHERE status = 'pending';

-- Only the allowed status moves; amounts and the bill photo (once attached) never change.
CREATE FUNCTION expenses_guard() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE lim numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'approved' THEN
      SELECT auto_approve_below INTO lim FROM expense_settings WHERE tenant_id = NEW.tenant_id;
      IF NEW.recurring_id IS NOT NULL OR NEW.decided_by IS NOT NULL OR NEW.amount >= coalesce(lim, 0) THEN
        RAISE EXCEPTION 'EXPENSE_NEEDS_APPROVAL' USING DETAIL = format('limit=%s', coalesce(lim, 0));
      END IF;
    ELSIF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'EXPENSE_STATUS_CHANGE';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.bill_document_id IS NOT NULL AND NEW.bill_document_id IS DISTINCT FROM OLD.bill_document_id THEN
    RAISE EXCEPTION 'EXPENSE_BILL_FIXED';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('approved','rejected') AND NEW.decided_by IS NOT NULL)
    OR (OLD.status = 'approved' AND NEW.status = 'reversed' AND NEW.reversed_by IS NOT NULL)) THEN
    RAISE EXCEPTION 'EXPENSE_STATUS_CHANGE';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER expenses_guard BEFORE INSERT OR UPDATE ON expenses FOR EACH ROW EXECUTE FUNCTION expenses_guard();

-- ---------- monthly budgets ----------
-- Changing a budget marks the old row 'replaced' and inserts a new one, so the history stays.
CREATE TABLE budgets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  period         text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  category_id    uuid NOT NULL,
  location_type  text NOT NULL CHECK (location_type IN ('outlet','warehouse','head_office')),
  outlet_id      uuid,
  warehouse_id   uuid,
  amount         numeric(14,2) NOT NULL CHECK (amount >= 0),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','replaced')),
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((location_type = 'outlet') = (outlet_id IS NOT NULL) AND (location_type = 'warehouse') = (warehouse_id IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES expense_categories (tenant_id, id)
);
CREATE UNIQUE INDEX budgets_one_active ON budgets (tenant_id, period, category_id, location_type, coalesce(outlet_id, warehouse_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status = 'active';

-- ---------- recurring → pending expenses (daily cron, as erp_platform; also safe to run many times) ----------
-- Creates this month's expense for every active template whose day has come. UNIQUE (recurring_id, period) makes
-- a second run, or a run after a crash, create nothing.
CREATE FUNCTION generate_recurring_expenses(p_today date, p_tenant uuid DEFAULT NULL) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE r record; n int := 0; c int; per text := to_char(p_today, 'YYYY-MM'); num text; eid uuid;
BEGIN
  FOR r IN
    SELECT x.* FROM recurring_expenses x JOIN tenants t ON t.id = x.tenant_id AND t.status = 'active'
    WHERE x.status = 'active' AND x.starts_on <= p_today AND x.day_of_month <= extract(day FROM p_today)
      AND (p_tenant IS NULL OR x.tenant_id = p_tenant)
      AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.tenant_id = x.tenant_id AND e.recurring_id = x.id AND e.period = per)
    ORDER BY x.tenant_id, x.created_at
  LOOP
    PERFORM set_config('app.tenant_id', r.tenant_id::text, true);
    num := next_number('expense', 'EXP-', 5);
    INSERT INTO expenses (tenant_id, number, location_type, outlet_id, warehouse_id, category_id, expense_date, amount, gst_amount,
                          payment_method, paid_to, notes, recurring_id, period, idempotency_key)
    VALUES (r.tenant_id, num, r.location_type, r.outlet_id, r.warehouse_id, r.category_id,
            make_date(extract(year FROM p_today)::int, extract(month FROM p_today)::int, r.day_of_month),
            r.amount, r.gst_amount, r.payment_method, r.paid_to, 'Monthly: ' || r.name, r.id, per, gen_random_uuid())
    ON CONFLICT (tenant_id, recurring_id, period) DO NOTHING
    RETURNING id INTO eid;
    GET DIAGNOSTICS c = ROW_COUNT;
    IF c > 0 THEN
      n := n + 1;
      INSERT INTO notifications (tenant_id, audience, kind, title, body, link, dedupe_key, outlet_id)
      VALUES (r.tenant_id, 'expenses.approve', 'expense_pending', 'Monthly expense to approve: ' || left(r.name, 100),
              num || ' · ₹' || to_char(r.amount, 'FM99,99,99,990.00') || ' · ' || left(r.paid_to, 80),
              '/expenses/' || eid, 'expense:' || eid || ':pending', r.outlet_id)
      ON CONFLICT (tenant_id, dedupe_key) DO NOTHING;
    END IF;
  END LOOP;
  RETURN n;
END
$$;

-- ---------- permissions ----------
UPDATE roles SET permissions = array_append(permissions, 'reports.pnl')
WHERE code = 'accounts_manager' AND NOT 'reports.pnl' = ANY(permissions);

-- ---------- grants, RLS, audit ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['expense_settings','expense_categories','recurring_expenses','expenses','budgets'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_rows ON %I TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('CREATE POLICY platform_all ON %I TO erp_platform USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    EXECUTE format('GRANT SELECT ON %I TO erp_platform', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t || '_audit', t);
  END LOOP;
END $$;
GRANT UPDATE (auto_approve_below, updated_at) ON expense_settings TO erp_app;
GRANT UPDATE (status) ON expense_categories TO erp_app;
GRANT UPDATE (status, stopped_by, stopped_at) ON recurring_expenses TO erp_app;
GRANT UPDATE (status, decision_note, decided_by, decided_at, reversal_note, reversed_by, reversed_at, bill_document_id) ON expenses TO erp_app;
GRANT UPDATE (status) ON budgets TO erp_app;
GRANT EXECUTE ON FUNCTION generate_recurring_expenses(date, uuid) TO erp_platform;
REVOKE EXECUTE ON FUNCTION generate_recurring_expenses(date, uuid), seed_expense_categories(uuid) FROM PUBLIC;

-- Every existing business gets the default categories and settings.
SELECT seed_expense_categories(id) FROM tenants;
