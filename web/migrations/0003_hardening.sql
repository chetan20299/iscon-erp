-- Defence in depth: every table has RLS on, and Supabase's public API roles get nothing.
-- On Supabase, the auto-generated Data API (PostgREST) uses roles anon/authenticated, which receive
-- default grants on tables in schema public. This app never uses the Data API, so remove all access.

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY; -- owner only; no policies

CREATE POLICY app_all ON sessions TO erp_app USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON sessions TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY app_all ON login_attempts TO erp_app USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON login_attempts TO erp_platform USING (true) WITH CHECK (true);

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END $$;
