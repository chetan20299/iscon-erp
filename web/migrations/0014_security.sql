-- Phase 9: two-step login (TOTP MFA), recovery codes, rate limits.
--
-- MFA tables are per USER (global identity), not per tenant, like sessions and login_attempts:
-- one person with access to two businesses has one authenticator. They get no row-audit trigger
-- (the trigger would copy the encrypted secret / code hashes into audit_logs); the app writes
-- auth.mfa_* events with auditEvent instead.

-- ---------- per-user TOTP secret (AES-256-GCM encrypted by the app with MFA_ENCRYPTION_KEY) ----------
CREATE TABLE user_mfa (
  user_id     uuid PRIMARY KEY REFERENCES users(id),
  secret_enc  text NOT NULL,          -- v1.<iv>.<tag>.<ciphertext>, base64url
  enabled_at  timestamptz,            -- null = set-up started but not confirmed, or turned off
  last_step   bigint NOT NULL DEFAULT 0, -- last accepted 30-second step: a code is never accepted twice
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER user_mfa_updated BEFORE UPDATE ON user_mfa FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- one-time recovery codes (SHA-256 of an 80-bit random code) ----------
CREATE TABLE mfa_recovery_codes (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  code_hash   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  used_at     timestamptz,
  revoked_at  timestamptz            -- set when a new set is made or MFA is turned off
);
CREATE INDEX mfa_recovery_codes_user ON mfa_recovery_codes (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;

-- ---------- login step 2: a session is unusable until its pending step is done ----------
ALTER TABLE sessions ADD COLUMN mfa_pending text CHECK (mfa_pending IN ('verify', 'enrol'));

-- ---------- per-business switch: Brand Admins must use two-step login (on by default) ----------
ALTER TABLE tenants ADD COLUMN mfa_required boolean NOT NULL DEFAULT true;
GRANT UPDATE (mfa_required) ON tenants TO erp_app;

-- ---------- fixed-window rate limit counters (one row per key; the window resets in place) ----------
CREATE TABLE rate_limits (
  key           text PRIMARY KEY CHECK (length(key) <= 200),
  window_start  timestamptz NOT NULL,
  count         int NOT NULL
);

-- Must this user finish two-step login? Needs to see roles across tenants, hence SECURITY DEFINER.
--   Super Admin: once any real (non-demo) business exists.
--   Brand Admin: in any real business that has not switched the rule off.
CREATE FUNCTION auth_mfa_required(p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT EXISTS (SELECT 1 FROM users u WHERE u.id = p_user_id AND u.is_platform_admin
                   AND EXISTS (SELECT 1 FROM tenants t WHERE NOT t.is_demo))
      OR EXISTS (SELECT 1 FROM memberships m JOIN roles r ON r.id = m.role_id JOIN tenants t ON t.id = m.tenant_id
                 WHERE m.user_id = p_user_id AND m.status = 'active' AND r.code = 'brand_admin'
                   AND t.mfa_required AND NOT t.is_demo)
$$;
REVOKE ALL ON FUNCTION auth_mfa_required(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_mfa_required(uuid) TO erp_app, erp_platform;

-- ---------- grants (no DELETE) ----------
GRANT SELECT, INSERT, UPDATE (secret_enc, enabled_at, last_step) ON user_mfa TO erp_app;
GRANT SELECT, INSERT, UPDATE (used_at, revoked_at) ON mfa_recovery_codes TO erp_app;
GRANT USAGE ON SEQUENCE mfa_recovery_codes_id_seq TO erp_app;
GRANT SELECT, INSERT, UPDATE (window_start, count) ON rate_limits TO erp_app;
-- Super Admin support: see whether a user has MFA, and turn it off for a locked-out user.
GRANT SELECT, UPDATE (enabled_at) ON user_mfa TO erp_platform;
GRANT SELECT, UPDATE (revoked_at) ON mfa_recovery_codes TO erp_platform;

-- ---------- row level security: only your own MFA rows ----------
ALTER TABLE user_mfa ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_rows ON user_mfa TO erp_app
  USING (user_id = current_app_user_id()) WITH CHECK (user_id = current_app_user_id());
CREATE POLICY own_rows ON mfa_recovery_codes TO erp_app
  USING (user_id = current_app_user_id()) WITH CHECK (user_id = current_app_user_id());
CREATE POLICY platform_all ON user_mfa TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON mfa_recovery_codes TO erp_platform USING (true) WITH CHECK (true);
-- Counters are keyed by IP / user / API key, never by tenant; same model as login_attempts.
CREATE POLICY app_all ON rate_limits TO erp_app USING (true) WITH CHECK (true);
