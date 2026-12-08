-- Phase 8: SaaS billing and subscription lifecycle.
--
--   * subscription_plans gets the Razorpay plan ids (one per billing cycle).
--   * subscriptions gets grace / scheduled-change / Razorpay columns. Lifecycle: trialing → grace (N days) → suspended
--     (read-only, nothing deleted); active → (period end unpaid) grace → suspended. Upgrades apply now; downgrades and
--     cycle changes are stored as pending_* and applied by the daily cron at pending_change_at.
--   * billing_invoices: what the business owes us. Only status moves (due → paid / void); amounts never change.
--   * billing_payments: insert-only money received (or a failed attempt). Never updated or deleted.
--   * billing_events: every Razorpay webhook (idempotent on event id) plus platform/system billing actions.
-- Tenants only READ their invoices and payments. Every billing write goes through erp_platform after the app has
-- checked billing.manage (tenant side) or is_platform_admin (platform side), or after the webhook signature is verified.

ALTER TABLE subscription_plans
  ADD COLUMN razorpay_plan_monthly text CHECK (razorpay_plan_monthly ~ '^plan_[A-Za-z0-9]{6,40}$'),
  ADD COLUMN razorpay_plan_yearly  text CHECK (razorpay_plan_yearly ~ '^plan_[A-Za-z0-9]{6,40}$');

ALTER TABLE subscriptions
  ADD COLUMN grace_ends_at            timestamptz,
  ADD COLUMN status_reason            text CHECK (length(status_reason) <= 300),
  ADD COLUMN pending_plan_id          uuid REFERENCES subscription_plans(id),
  ADD COLUMN pending_billing_cycle    text CHECK (pending_billing_cycle IN ('monthly','yearly')),
  ADD COLUMN pending_change_at        timestamptz,
  ADD COLUMN razorpay_subscription_id text CHECK (razorpay_subscription_id ~ '^sub_[A-Za-z0-9]{6,40}$'),
  ADD CONSTRAINT subscriptions_pending_complete
    CHECK ((pending_plan_id IS NULL) = (pending_change_at IS NULL) AND (pending_plan_id IS NULL) = (pending_billing_cycle IS NULL));
CREATE INDEX subscriptions_razorpay ON subscriptions (razorpay_subscription_id) WHERE razorpay_subscription_id IS NOT NULL;

CREATE SEQUENCE billing_invoice_seq;

CREATE TABLE billing_invoices (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 uuid NOT NULL REFERENCES tenants(id),
  number                    text NOT NULL UNIQUE DEFAULT ('SUB-' || lpad(nextval('billing_invoice_seq')::text, 6, '0')),
  subscription_id           uuid NOT NULL REFERENCES subscriptions(id),
  plan_id                   uuid NOT NULL REFERENCES subscription_plans(id),
  billing_cycle             text NOT NULL CHECK (billing_cycle IN ('monthly','yearly')),
  kind                      text NOT NULL CHECK (kind IN ('subscription','upgrade')), -- upgrade = prorated difference
  amount                    numeric(12,2) NOT NULL CHECK (amount >= 0),
  period_start              timestamptz,
  period_end                timestamptz,
  status                    text NOT NULL DEFAULT 'due' CHECK (status IN ('due','paid','void')),
  due_at                    timestamptz NOT NULL DEFAULT now(),
  paid_at                   timestamptz,
  razorpay_subscription_id  text,
  note                      text CHECK (length(note) <= 300),
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  UNIQUE (tenant_id, id)
);
CREATE INDEX billing_invoices_tenant ON billing_invoices (tenant_id, created_at DESC);
CREATE INDEX billing_invoices_due ON billing_invoices (status) WHERE status = 'due';
CREATE INDEX billing_invoices_razorpay ON billing_invoices (razorpay_subscription_id) WHERE razorpay_subscription_id IS NOT NULL;
-- At most one open renewal invoice per period (the cron may run many times a day).
CREATE UNIQUE INDEX billing_invoices_one_renewal ON billing_invoices (subscription_id, period_start)
  WHERE kind = 'subscription' AND status <> 'void' AND period_start IS NOT NULL;

CREATE TABLE billing_payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  invoice_id   uuid,
  amount       numeric(12,2) NOT NULL CHECK (amount >= 0),
  method       text NOT NULL CHECK (method IN ('razorpay','manual')),
  status       text NOT NULL CHECK (status IN ('captured','failed')),
  reference    text CHECK (length(reference) <= 120),  -- Razorpay payment id, or UTR / cheque no. for manual
  note         text CHECK (length(note) <= 300),
  recorded_by  uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES billing_invoices (tenant_id, id)
);
CREATE INDEX billing_payments_tenant ON billing_payments (tenant_id, created_at DESC);
CREATE UNIQUE INDEX billing_payments_razorpay ON billing_payments (reference) WHERE method = 'razorpay';

CREATE TABLE billing_events (
  id            bigserial PRIMARY KEY,
  provider      text NOT NULL CHECK (provider IN ('razorpay','platform','system')),
  event_id      text NOT NULL CHECK (length(event_id) <= 120),
  event_type    text NOT NULL CHECK (length(event_type) <= 80),
  tenant_id     uuid REFERENCES tenants(id),
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        text NOT NULL DEFAULT 'received' CHECK (status IN ('received','processed','ignored','failed')),
  error         text CHECK (length(error) <= 500),
  actor_id      uuid REFERENCES users(id),
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  UNIQUE (provider, event_id)
);
CREATE INDEX billing_events_recent ON billing_events (received_at DESC);
CREATE INDEX billing_events_tenant ON billing_events (tenant_id, received_at DESC);

-- ---------- audit + updated_at ----------
CREATE TRIGGER billing_invoices_audit AFTER INSERT OR UPDATE OR DELETE ON billing_invoices FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER billing_invoices_updated BEFORE UPDATE ON billing_invoices FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER billing_payments_audit AFTER INSERT OR UPDATE OR DELETE ON billing_payments FOR EACH ROW EXECUTE FUNCTION audit_row_change();
-- billing_events is itself the billing log (append-only apart from its processing status); no row audit.

-- ---------- RLS ----------
ALTER TABLE billing_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_events   ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_rows ON billing_invoices FOR SELECT TO erp_app USING (tenant_id = current_tenant_id());
CREATE POLICY tenant_rows ON billing_payments FOR SELECT TO erp_app USING (tenant_id = current_tenant_id());
CREATE POLICY platform_all ON billing_invoices TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON billing_payments TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON billing_events   TO erp_platform USING (true) WITH CHECK (true);
-- billing_events: no erp_app policy or grant; tenants never see raw provider payloads.

-- ---------- grants (no DELETE anywhere) ----------
GRANT SELECT ON billing_invoices, billing_payments TO erp_app;
GRANT SELECT, INSERT ON billing_invoices, billing_payments, billing_events TO erp_platform;
GRANT UPDATE (status, paid_at, note, updated_at) ON billing_invoices TO erp_platform;
GRANT UPDATE (tenant_id, status, error, processed_at, received_at) ON billing_events TO erp_platform;
GRANT USAGE ON SEQUENCE billing_invoice_seq, billing_events_id_seq TO erp_platform;
-- Billing reminders are written by the daily cron (platform role).
GRANT INSERT ON notifications TO erp_platform;
