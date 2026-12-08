-- Default SaaS plans. Super Admin edits these from /platform/plans; prices in INR.
-- Limit value null = unlimited. Feature keys must match FEATURES in src/lib/plans.ts.
INSERT INTO subscription_plans (code, name, description, price_monthly, price_yearly, trial_days, limits, features, sort_order) VALUES
('free_trial', 'Free Trial', 'Try the basics for 14 days.', 0, 0, 14,
 '{"max_brands":1,"max_outlets":2,"max_warehouses":1,"max_users":5,"max_monthly_transactions":1000,"max_storage_mb":200}',
 '{inventory_basic,reports_basic}', 1),
('starter', 'Starter', 'Small franchise operations.', 1499, 14990, 0,
 '{"max_brands":1,"max_outlets":5,"max_warehouses":1,"max_users":15,"max_monthly_transactions":10000,"max_storage_mb":1024}',
 '{inventory_basic,reports_basic,franchise_ordering}', 2),
('growth', 'Growth', 'Multiple outlets, vendors, purchases and payment tracking.', 3999, 39990, 0,
 '{"max_brands":1,"max_outlets":25,"max_warehouses":3,"max_users":60,"max_monthly_transactions":50000,"max_storage_mb":5120}',
 '{inventory_basic,reports_basic,franchise_ordering,vendors,purchases,payments}', 3),
('professional', 'Professional', 'Recipe/BOM, sales reconciliation, fraud detection, detailed reports.', 8999, 89990, 0,
 '{"max_brands":2,"max_outlets":100,"max_warehouses":10,"max_users":250,"max_monthly_transactions":250000,"max_storage_mb":20480}',
 '{inventory_basic,inventory_advanced,reports_basic,reports_advanced,franchise_ordering,vendors,purchases,payments,recipes,sales_reconciliation,fraud_detection,expenses}', 4),
('enterprise', 'Enterprise', 'Negotiated limits, multiple brands, custom integrations, priority support.', 0, 0, 0,
 '{"max_brands":null,"max_outlets":null,"max_warehouses":null,"max_users":null,"max_monthly_transactions":null,"max_storage_mb":null}',
 '{inventory_basic,inventory_advanced,reports_basic,reports_advanced,franchise_ordering,vendors,purchases,payments,recipes,sales_reconciliation,fraud_detection,expenses,advanced_permissions,multi_brand,api_access,priority_support}', 5);
