-- Outlet reorder levels: per outlet and item, the stock level that counts as "low" and how much to order then.
-- Warehouses keep using products.reorder_level / reorder_qty. Rows are never deleted: clearing sets the level to 0.
-- Edited by Head Office or area managers (permission inventory.reorder, outlets in their scope).

CREATE TABLE outlet_reorder_levels (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  outlet_id      uuid NOT NULL,
  product_id     uuid NOT NULL,
  reorder_level  numeric(18,4) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0 AND reorder_level <= 1e9), -- in the item's stock unit
  reorder_qty    numeric(18,4) CHECK (reorder_qty IS NULL OR (reorder_qty > 0 AND reorder_qty <= 1e9)),
  updated_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, outlet_id, product_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX outlet_reorder_levels_low ON outlet_reorder_levels (tenant_id, outlet_id) WHERE reorder_level > 0;

ALTER TABLE outlet_reorder_levels ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_rows ON outlet_reorder_levels TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY platform_all ON outlet_reorder_levels TO erp_platform USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON outlet_reorder_levels TO erp_app;
GRANT UPDATE (reorder_level, reorder_qty, updated_by, updated_at) ON outlet_reorder_levels TO erp_app;
GRANT SELECT ON outlet_reorder_levels TO erp_platform;
CREATE TRIGGER outlet_reorder_levels_audit AFTER INSERT OR UPDATE OR DELETE ON outlet_reorder_levels FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER outlet_reorder_levels_updated BEFORE UPDATE ON outlet_reorder_levels FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Area managers set reorder levels for their outlets (Brand Admin always has every permission).
UPDATE roles SET permissions = array_append(permissions, 'inventory.reorder')
WHERE code = 'area_manager' AND NOT 'inventory.reorder' = ANY(permissions);
