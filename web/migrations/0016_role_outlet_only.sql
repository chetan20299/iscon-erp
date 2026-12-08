-- Security audit M4: "no warehouses listed = every warehouse" must not apply to franchise / outlet staff.
-- Until now this was keyed on three system role codes, so a custom "franchise staff" role saw every warehouse.
-- roles.outlet_only marks roles that work only at outlets: they never see or act on a warehouse (lib/scope.ts).
-- No new table: roles already has RLS, the audit trigger and erp_app UPDATE.
ALTER TABLE roles ADD COLUMN outlet_only boolean NOT NULL DEFAULT false;

UPDATE roles SET outlet_only = true WHERE code IN ('franchise_owner', 'outlet_manager', 'cart_operator');

-- Existing custom roles: outlet-only unless they hold a head-office or warehouse permission.
-- A Brand Admin can change it per role in Roles.
UPDATE roles SET outlet_only = true
WHERE code IS NULL AND NOT permissions && ARRAY['purchase.request', 'purchase.approve', 'purchase.receive', 'payments.view', 'payments.record',
  'payments.approve', 'vendors.view', 'warehouses.manage', 'orders.approve', 'orders.dispatch', 'inventory.adjust']::text[];
