-- Reorder suggestions subtract stock already on order (lib/reorder.ts): those lookups go by product.
CREATE INDEX IF NOT EXISTS purchase_request_lines_product ON purchase_request_lines (tenant_id, product_id);
CREATE INDEX IF NOT EXISTS purchase_order_lines_product ON purchase_order_lines (tenant_id, product_id);
CREATE INDEX IF NOT EXISTS franchise_order_lines_product ON franchise_order_lines (tenant_id, product_id);
