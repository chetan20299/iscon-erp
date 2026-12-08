-- Phase 8/9 follow-ups: tenant-side plan cancellation and stored server errors.
--
--   * subscriptions.cancel_requested_at: set when the business cancels its plan. The plan runs to the end of the
--     paid period (or trial); the daily job then makes the account read-only (status suspended, cancelled_at set).
--     Nothing is deleted. Cleared again when the business undoes the cancel before that date.
--     erp_platform already has UPDATE on subscriptions (0001); tenants still only read it.
--   * error_logs: unexpected server errors written by logError (lib/log.ts). Platform-wide (no tenant_id), holds no
--     personal data beyond the user id and request id. The app may only INSERT; the Super Admin may only SELECT.
--     No UPDATE or DELETE grant: the platform page shows the last 30 days by query filter. Prune old rows with the
--     owner role if the table ever grows large.
--   * Super Admin MFA reset uses the grants from 0014 (user_mfa.enabled_at, mfa_recovery_codes.revoked_at) and
--     sessions.revoked_at (0001); nothing new is needed for it.

ALTER TABLE subscriptions ADD COLUMN cancel_requested_at timestamptz;

CREATE TABLE error_logs (
  id          bigserial PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  source      text NOT NULL CHECK (length(source) <= 80),   -- logError's message key, e.g. action_failed
  error       text CHECK (length(error) <= 500),            -- error name + message, emails and long numbers masked
  route       text CHECK (length(route) <= 200),
  request_id  text CHECK (length(request_id) <= 100),
  user_id     uuid                                          -- no FK: logging must never fail on it
);
CREATE INDEX error_logs_recent ON error_logs (created_at DESC);

ALTER TABLE error_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_insert ON error_logs FOR INSERT TO erp_app WITH CHECK (true);
CREATE POLICY platform_read ON error_logs FOR SELECT TO erp_platform USING (true);

GRANT INSERT ON error_logs TO erp_app;
GRANT USAGE ON SEQUENCE error_logs_id_seq TO erp_app;
GRANT SELECT ON error_logs TO erp_platform;
