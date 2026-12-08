-- Phase 7 follow-ups: lock date, custom expense categories, "your expense was decided" notifications.
--
--   * tenants.lock_date: "no changes on or before this date". Set in Settings by settings.manage. A trigger on every
--     money / stock table refuses (DATE_LOCKED) to
--       - insert a row dated on or before the lock date, and
--       - change the status (reverse, cancel, bounce, approve, post …) of a row dated on or before it.
--     Rejecting a still-pending row is allowed, so nothing is left stuck waiting.
--     Dates checked: sales_entries.business_date, expenses.expense_date, purchase_invoices.invoice_date,
--     vendor_payments.paid_on, franchise_invoices.invoice_date, franchise_payments.paid_on, and for stock_movements the
--     IST day it was made (created_at) — for a stock reversal, the day of the movement it reverses.
--     The trigger runs for every role (erp_app, erp_platform crons), so the app cannot get round it.
--   * expense_categories.name may now be renamed (categories are never deleted; status archived = turned off).
--   * notifications.user_id: a notification for one person only (e.g. the maker of an expense). When set,
--     only that user sees it; audience is ignored.

-- ---------- lock date ----------
ALTER TABLE tenants ADD COLUMN lock_date date;
COMMENT ON COLUMN tenants.lock_date IS 'No money or stock entries dated on or before this day (NULL = no lock)';
GRANT UPDATE (lock_date) ON tenants TO erp_app;

-- TG_ARGV[0] = the date column; 'created_at' means the IST day of created_at.
CREATE FUNCTION lock_date_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE lk date; d date; n jsonb := to_jsonb(NEW); o jsonb;
BEGIN
  SELECT lock_date INTO lk FROM tenants WHERE id = NEW.tenant_id;
  IF lk IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    o := to_jsonb(OLD);
    IF n->>'status' IS NOT DISTINCT FROM o->>'status' OR n->>'status' = 'rejected' THEN RETURN NEW; END IF;
    n := o;  -- the row's own date decides
  END IF;
  IF TG_ARGV[0] = 'created_at' THEN
    d := ((n->>'created_at')::timestamptz AT TIME ZONE 'Asia/Kolkata')::date;
  ELSE
    d := (n->>TG_ARGV[0])::date;
  END IF;
  IF TG_TABLE_NAME = 'stock_movements' AND n->>'reverses_movement_id' IS NOT NULL THEN
    SELECT least(d, (created_at AT TIME ZONE 'Asia/Kolkata')::date) INTO d FROM stock_movements WHERE id = (n->>'reverses_movement_id')::uuid;
  END IF;
  IF d <= lk THEN
    RAISE EXCEPTION 'DATE_LOCKED' USING DETAIL = format('lock_date=%s date=%s table=%s', lk, d, TG_TABLE_NAME);
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER sales_entries_lock      BEFORE INSERT OR UPDATE ON sales_entries      FOR EACH ROW EXECUTE FUNCTION lock_date_guard('business_date');
CREATE TRIGGER expenses_lock           BEFORE INSERT OR UPDATE ON expenses           FOR EACH ROW EXECUTE FUNCTION lock_date_guard('expense_date');
CREATE TRIGGER purchase_invoices_lock  BEFORE INSERT OR UPDATE ON purchase_invoices  FOR EACH ROW EXECUTE FUNCTION lock_date_guard('invoice_date');
CREATE TRIGGER vendor_payments_lock    BEFORE INSERT OR UPDATE ON vendor_payments    FOR EACH ROW EXECUTE FUNCTION lock_date_guard('paid_on');
CREATE TRIGGER franchise_invoices_lock BEFORE INSERT OR UPDATE ON franchise_invoices FOR EACH ROW EXECUTE FUNCTION lock_date_guard('invoice_date');
CREATE TRIGGER franchise_payments_lock BEFORE INSERT OR UPDATE ON franchise_payments FOR EACH ROW EXECUTE FUNCTION lock_date_guard('paid_on');
CREATE TRIGGER stock_movements_lock    BEFORE INSERT ON stock_movements              FOR EACH ROW EXECUTE FUNCTION lock_date_guard('created_at');
REVOKE EXECUTE ON FUNCTION lock_date_guard() FROM PUBLIC;

-- Monthly expenses made by the daily job: a day already locked moves to the day after the lock date, so one locked
-- business never stops the job for everyone else. (Same as 0011 otherwise.)
CREATE OR REPLACE FUNCTION generate_recurring_expenses(p_today date, p_tenant uuid DEFAULT NULL) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE r record; n int := 0; c int; per text := to_char(p_today, 'YYYY-MM'); num text; eid uuid; d date;
BEGIN
  FOR r IN
    SELECT x.*, t.lock_date FROM recurring_expenses x JOIN tenants t ON t.id = x.tenant_id AND t.status = 'active'
    WHERE x.status = 'active' AND x.starts_on <= p_today AND x.day_of_month <= extract(day FROM p_today)
      AND (p_tenant IS NULL OR x.tenant_id = p_tenant)
      AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.tenant_id = x.tenant_id AND e.recurring_id = x.id AND e.period = per)
    ORDER BY x.tenant_id, x.created_at
  LOOP
    PERFORM set_config('app.tenant_id', r.tenant_id::text, true);
    d := make_date(extract(year FROM p_today)::int, extract(month FROM p_today)::int, r.day_of_month);
    IF r.lock_date IS NOT NULL AND d <= r.lock_date THEN d := r.lock_date + 1; END IF;
    num := next_number('expense', 'EXP-', 5);
    INSERT INTO expenses (tenant_id, number, location_type, outlet_id, warehouse_id, category_id, expense_date, amount, gst_amount,
                          payment_method, paid_to, notes, recurring_id, period, idempotency_key)
    VALUES (r.tenant_id, num, r.location_type, r.outlet_id, r.warehouse_id, r.category_id, d,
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
REVOKE EXECUTE ON FUNCTION generate_recurring_expenses(date, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION generate_recurring_expenses(date, uuid) TO erp_platform;

-- ---------- custom expense categories ----------
GRANT UPDATE (name) ON expense_categories TO erp_app;

-- ---------- notifications for one person ----------
ALTER TABLE notifications ADD COLUMN user_id uuid REFERENCES users(id);
CREATE INDEX notifications_user ON notifications (tenant_id, user_id, created_at DESC) WHERE user_id IS NOT NULL;
