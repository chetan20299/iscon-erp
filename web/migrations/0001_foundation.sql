-- Phase 1: foundation — tenancy, plans, subscriptions, identity, RBAC, sessions, audit.
--
-- Security model
--   * Migrations run as the database owner.
--   * erp_app      : used by all tenant-scoped app code. Row Level Security limits it to the
--                    tenant set in the transaction-local setting app.tenant_id.
--   * erp_platform : used only by Super Admin code paths, after the app has verified
--                    users.is_platform_admin. Has explicit allow-all policies.
--   If app.tenant_id is not set, tenant-scoped queries return nothing (fail closed).

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app') THEN CREATE ROLE erp_app NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_platform') THEN CREATE ROLE erp_platform NOLOGIN; END IF;
END $$;

GRANT USAGE ON SCHEMA public TO erp_app, erp_platform;

-- ---------- request context helpers ----------
CREATE FUNCTION current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION current_app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------- SaaS plans (platform-level) ----------
CREATE TABLE subscription_plans (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_]{2,40}$'),
  name           text NOT NULL,
  description    text NOT NULL DEFAULT '',
  price_monthly  numeric(12,2) NOT NULL DEFAULT 0 CHECK (price_monthly >= 0),
  price_yearly   numeric(12,2) NOT NULL DEFAULT 0 CHECK (price_yearly >= 0),
  trial_days     int NOT NULL DEFAULT 0 CHECK (trial_days BETWEEN 0 AND 365),
  -- null value for a limit = unlimited
  limits         jsonb NOT NULL DEFAULT '{}'::jsonb,
  features       text[] NOT NULL DEFAULT '{}',
  is_active      boolean NOT NULL DEFAULT true,
  is_public      boolean NOT NULL DEFAULT true,
  sort_order     int NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------- tenants (one SaaS customer) ----------
CREATE TABLE tenants (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  legal_name       text,
  gstin            text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  contact_email    text NOT NULL,
  contact_phone    text,
  state            text,
  city             text,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  status_reason    text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- ---------- franchise brands (a tenant can run several on Enterprise) ----------
CREATE TABLE brands (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9]{2,12}$'),
  industry    text NOT NULL DEFAULT 'food_cart'
              CHECK (industry IN ('food_cart','qsr','restaurant','retail','services','other')),
  currency    char(3) NOT NULL DEFAULT 'INR',
  timezone    text NOT NULL DEFAULT 'Asia/Kolkata',
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

-- ---------- subscriptions (history kept; at most one current per tenant) ----------
CREATE TABLE subscriptions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id),
  plan_id               uuid NOT NULL REFERENCES subscription_plans(id),
  status                text NOT NULL CHECK (status IN ('trialing','active','past_due','grace','suspended','cancelled','expired')),
  billing_cycle         text NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly','yearly')),
  price                 numeric(12,2) NOT NULL DEFAULT 0 CHECK (price >= 0), -- price locked at subscribe time
  trial_ends_at         timestamptz,
  current_period_start  timestamptz NOT NULL DEFAULT now(),
  current_period_end    timestamptz NOT NULL,
  cancelled_at          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (current_period_end > current_period_start)
);
CREATE UNIQUE INDEX subscriptions_one_current ON subscriptions (tenant_id)
  WHERE status IN ('trialing','active','past_due','grace','suspended');

-- ---------- users (global identity; tenant access is via memberships) ----------
CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 text NOT NULL CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  full_name             text NOT NULL CHECK (length(trim(full_name)) BETWEEN 2 AND 120),
  phone                 text CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{10,15}$'),
  password_hash         text NOT NULL,
  is_platform_admin     boolean NOT NULL DEFAULT false,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  must_change_password  boolean NOT NULL DEFAULT false,
  preferred_language    text NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en','hi','gu')),
  last_login_at         timestamptz,
  password_changed_at   timestamptz NOT NULL DEFAULT now(),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (email);

-- ---------- roles (per tenant; system roles are created at registration) ----------
CREATE TABLE roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  code         text,                 -- set for system roles, e.g. 'brand_admin'
  name         text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 60),
  description  text NOT NULL DEFAULT '',
  is_system    boolean NOT NULL DEFAULT false,
  permissions  text[] NOT NULL DEFAULT '{}', -- keys validated against src/lib/permissions.ts
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX roles_system_code ON roles (tenant_id, code) WHERE code IS NOT NULL;

-- ---------- memberships (user ↔ tenant, with role and location scope) ----------
CREATE TABLE memberships (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  user_id        uuid NOT NULL REFERENCES users(id),
  role_id        uuid NOT NULL,
  brand_id       uuid,                          -- null = all brands of the tenant
  outlet_ids     uuid[] NOT NULL DEFAULT '{}',  -- empty = all outlets (FKs checked in app until Phase 2)
  warehouse_ids  uuid[] NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_by     uuid REFERENCES users(id),
  disabled_at    timestamptz,
  disabled_by    uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id),
  -- composite FKs make cross-tenant role/brand references impossible
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands (tenant_id, id)
);
CREATE INDEX memberships_user ON memberships (user_id);

-- ---------- sessions (opaque token; only its SHA-256 is stored) ----------
CREATE TABLE sessions (
  id            text PRIMARY KEY,           -- sha256(token) hex
  user_id       uuid NOT NULL REFERENCES users(id),
  tenant_id     uuid REFERENCES tenants(id), -- active tenant, null until chosen / for platform admin
  ip            text,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX sessions_user ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE login_attempts (
  id          bigserial PRIMARY KEY,
  email       text NOT NULL,
  ip          text,
  success     boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_email ON login_attempts (email, created_at DESC);
CREATE INDEX login_attempts_ip ON login_attempts (ip, created_at DESC);

-- ---------- audit log (append-only) ----------
CREATE TABLE audit_logs (
  id          bigserial PRIMARY KEY,
  tenant_id   uuid,
  user_id     uuid,
  action      text NOT NULL,      -- INSERT / UPDATE / DELETE or an event like 'auth.login'
  entity      text NOT NULL,
  entity_id   text,
  old_data    jsonb,
  new_data    jsonb,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_tenant ON audit_logs (tenant_id, created_at DESC);
CREATE INDEX audit_logs_entity ON audit_logs (entity, entity_id);

CREATE FUNCTION audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END $$;
CREATE TRIGGER audit_logs_no_change BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();

-- Row-change auditing for every audited table. Runs as owner so erp_app needs no broad grants.
CREATE FUNCTION audit_row_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  o jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) - 'password_hash' END;
  n jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) - 'password_hash' END;
BEGIN
  IF TG_OP = 'UPDATE' AND o = n THEN RETURN NEW; END IF; -- password-only changes are logged by the app as auth.password_changed
  INSERT INTO audit_logs (tenant_id, user_id, action, entity, entity_id, old_data, new_data)
  VALUES (
    coalesce((coalesce(n, o) ->> 'tenant_id')::uuid, CASE WHEN TG_TABLE_NAME = 'tenants' THEN (coalesce(n, o) ->> 'id')::uuid END),
    current_app_user_id(), TG_OP, TG_TABLE_NAME, coalesce(n, o) ->> 'id', o, n);
  RETURN coalesce(NEW, OLD);
END
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscription_plans','tenants','brands','subscriptions','users','roles','memberships'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_updated BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t, t);
  END LOOP;
END $$;

-- ---------- auth helpers that must see across tenants (narrow, SECURITY DEFINER) ----------
CREATE FUNCTION auth_find_user(p_email text)
RETURNS TABLE (id uuid, password_hash text, status text, is_platform_admin boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT id, password_hash, status, is_platform_admin FROM users WHERE email = lower(trim(p_email)) $$;

-- Creates the user if the email is new, otherwise returns the existing id unchanged
-- (an existing user keeps their own password; they just gain a membership).
CREATE FUNCTION invite_find_or_create_user(p_email text, p_full_name text, p_phone text, p_password_hash text)
RETURNS TABLE (user_id uuid, created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE v_id uuid;
BEGIN
  IF current_tenant_id() IS NULL THEN RAISE EXCEPTION 'tenant context required'; END IF;
  SELECT u.id INTO v_id FROM users u WHERE u.email = lower(trim(p_email));
  IF v_id IS NOT NULL THEN RETURN QUERY SELECT v_id, false; RETURN; END IF;
  INSERT INTO users (email, full_name, phone, password_hash, must_change_password)
  VALUES (lower(trim(p_email)), trim(p_full_name), nullif(p_phone, ''), p_password_hash, true)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, true;
END
$$;

REVOKE ALL ON FUNCTION auth_find_user(text), invite_find_or_create_user(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_user(text), invite_find_or_create_user(text, text, text, text) TO erp_app;

-- ---------- grants (no DELETE anywhere: records are disabled/cancelled, never removed) ----------
GRANT SELECT ON subscription_plans TO erp_app;
GRANT SELECT, UPDATE ON tenants TO erp_app;
GRANT SELECT, INSERT, UPDATE ON brands, roles, memberships TO erp_app;
GRANT SELECT ON subscriptions TO erp_app;
GRANT SELECT, UPDATE (full_name, phone, preferred_language, password_hash, must_change_password, password_changed_at, last_login_at) ON users TO erp_app;
GRANT SELECT, INSERT, UPDATE ON sessions TO erp_app;
GRANT SELECT, INSERT ON login_attempts, audit_logs TO erp_app;
GRANT USAGE ON SEQUENCE login_attempts_id_seq, audit_logs_id_seq TO erp_app;

GRANT SELECT, INSERT, UPDATE ON subscription_plans, tenants, brands, subscriptions, users, roles, memberships, sessions TO erp_platform;
GRANT SELECT, INSERT ON login_attempts, audit_logs TO erp_platform;
GRANT USAGE ON SEQUENCE login_attempts_id_seq, audit_logs_id_seq TO erp_platform;

-- ---------- row level security ----------
ALTER TABLE subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants            ENABLE ROW LEVEL SECURITY;
ALTER TABLE brands             ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE users              ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles              ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships        ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs         ENABLE ROW LEVEL SECURITY;

CREATE POLICY platform_all ON subscription_plans TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON tenants            TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON brands             TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON subscriptions      TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON users              TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON roles              TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON memberships        TO erp_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON audit_logs         TO erp_platform USING (true) WITH CHECK (true);

CREATE POLICY plans_read ON subscription_plans FOR SELECT TO erp_app
  USING (is_active OR id IN (SELECT plan_id FROM subscriptions WHERE tenant_id = current_tenant_id()));

-- A user may see their own memberships in every tenant (for the tenant switcher)…
CREATE POLICY memberships_read ON memberships FOR SELECT TO erp_app
  USING (tenant_id = current_tenant_id() OR user_id = current_app_user_id());
CREATE POLICY memberships_write ON memberships FOR INSERT TO erp_app WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY memberships_update ON memberships FOR UPDATE TO erp_app
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- …and the names of those tenants.
CREATE POLICY tenants_read ON tenants FOR SELECT TO erp_app
  USING (id = current_tenant_id() OR id IN (SELECT tenant_id FROM memberships WHERE user_id = current_app_user_id()));
CREATE POLICY tenants_update ON tenants FOR UPDATE TO erp_app
  USING (id = current_tenant_id()) WITH CHECK (id = current_tenant_id());

CREATE POLICY tenant_rows ON brands        TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY tenant_rows ON roles         TO erp_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY tenant_rows ON subscriptions FOR SELECT TO erp_app USING (tenant_id = current_tenant_id());

-- Users: yourself, plus members of the current tenant. Only yourself is updatable.
CREATE POLICY users_read ON users FOR SELECT TO erp_app
  USING (id = current_app_user_id() OR id IN (SELECT user_id FROM memberships WHERE tenant_id = current_tenant_id()));
CREATE POLICY users_update_self ON users FOR UPDATE TO erp_app
  USING (id = current_app_user_id()) WITH CHECK (id = current_app_user_id());

CREATE POLICY audit_read ON audit_logs FOR SELECT TO erp_app USING (tenant_id = current_tenant_id());
CREATE POLICY audit_insert ON audit_logs FOR INSERT TO erp_app
  WITH CHECK (tenant_id IS NULL OR tenant_id = current_tenant_id());
