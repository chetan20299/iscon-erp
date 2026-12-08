-- Printable money documents (business logo + details) and one business-wide GST price mode.
--
-- GST price mode (purchase_settings.gst_price_mode):
--   standard  = menu prices include GST, purchase and franchise prices exclude GST (the original behaviour)
--   inclusive = every price entered includes GST
--   exclusive = every price entered excludes GST; GST is added on top
-- Each money document stores the mode it was calculated with (prices_include_gst). The column is not in any
-- UPDATE grant, so a saved document never changes when the setting changes. Existing rows get the mode they
-- were actually calculated with: sales included GST, everything else excluded it.

-- ---------- business details printed on documents ----------
ALTER TABLE tenants
  ADD COLUMN address          text CHECK (length(address) <= 300),
  ADD COLUMN pincode          text CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$'),
  ADD COLUMN invoice_terms    text NOT NULL DEFAULT '' CHECK (length(invoice_terms) <= 1000),
  ADD COLUMN logo_document_id uuid,
  ADD CONSTRAINT tenants_logo_fk FOREIGN KEY (id, logo_document_id) REFERENCES documents (tenant_id, id);
GRANT UPDATE (address, pincode, invoice_terms, logo_document_id) ON tenants TO erp_app;

-- ---------- GST price mode ----------
ALTER TABLE purchase_settings
  ADD COLUMN gst_price_mode text NOT NULL DEFAULT 'standard' CHECK (gst_price_mode IN ('standard','inclusive','exclusive'));
GRANT UPDATE (gst_price_mode) ON purchase_settings TO erp_app;

-- Snapshot per document (insert-only: no UPDATE grant).
ALTER TABLE sales_entries      ADD COLUMN prices_include_gst boolean NOT NULL DEFAULT true;
ALTER TABLE franchise_orders   ADD COLUMN prices_include_gst boolean NOT NULL DEFAULT false;
ALTER TABLE franchise_invoices ADD COLUMN prices_include_gst boolean NOT NULL DEFAULT false;
ALTER TABLE purchase_orders    ADD COLUMN prices_include_gst boolean NOT NULL DEFAULT false;
ALTER TABLE purchase_invoices  ADD COLUMN prices_include_gst boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN purchase_settings.gst_price_mode IS 'standard | inclusive | exclusive: whether entered prices include GST';
COMMENT ON COLUMN sales_entries.prices_include_gst IS 'GST mode the entry was calculated with (snapshot; never changes)';
COMMENT ON COLUMN franchise_orders.prices_include_gst IS 'GST mode the order was priced with (snapshot; its invoice uses the same)';
COMMENT ON COLUMN franchise_invoices.prices_include_gst IS 'GST mode the invoice was calculated with (snapshot)';
COMMENT ON COLUMN purchase_orders.prices_include_gst IS 'GST mode the order was priced with (snapshot; bills against it use the same)';
COMMENT ON COLUMN purchase_invoices.prices_include_gst IS 'GST mode the bill was calculated with (snapshot)';
