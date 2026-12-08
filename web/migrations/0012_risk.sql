-- Phase 7: variance and fraud rules → risk alerts → investigations with notes and files.
--
-- Rules are SQL checks over existing data (sales, recipe use, stock ledger, counts, outlet orders, payments,
-- expenses). They run daily from cron and on demand ("Run checks now"). Each alert is unique per
-- rule + subject + period, so running the checks again never creates a second alert.
-- Alert status: open → investigating → resolved / dismissed (a note is required to close).
-- Risk data is Head Office data: on top of tenant RLS, only people whose role holds risk.view can read it.

-- ---------- investigation files use the documents table ----------
-- Built from the live constraint so entity types added by other Phase 7 migrations are kept.
DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
  WHERE conname = 'documents_entity_type_check' AND conrelid = 'documents'::regclass;
  IF def NOT LIKE '%''investigation''%' THEN
    ALTER TABLE documents DROP CONSTRAINT documents_entity_type_check;
    EXECUTE 'ALTER TABLE documents ADD CONSTRAINT documents_entity_type_check ' || replace(def, '])', ', ''investigation''::text])');
  END IF;
END $$;

-- ---------- who may see risk data ----------
-- True when the signed-in person's role holds the permission (Brand Admin holds everything).
-- A system job (cron) runs without a person (app.user_id empty) and may see its own tenant's rows.
CREATE FUNCTION app_user_can(p text) RETURNS boolean LANGUAGE sql STABLE AS
$$
  SELECT current_app_user_id() IS NULL OR EXISTS (
    SELECT 1 FROM memberships m JOIN roles r ON r.id = m.role_id
    WHERE m.user_id = current_app_user_id() AND m.tenant_id = current_tenant_id() AND m.status = 'active'
      AND (r.code = 'brand_admin' OR p = ANY(r.permissions)))
$$;

-- ---------- rules (one row per rule per business; defaults are added by the app) ----------
CREATE TABLE risk_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  code        text NOT NULL CHECK (code ~ '^[a-z_]{3,40}$'),
  enabled     boolean NOT NULL DEFAULT true,
  threshold   numeric(14,2) NOT NULL CHECK (threshold >= 0),
  severity    text NOT NULL CHECK (severity IN ('low','medium','high')),
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, id)
);

-- ---------- investigations ----------
CREATE TABLE investigations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  number        text NOT NULL,                       -- INV-00001
  title         text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 160),
  outlet_id     uuid,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  outcome       text CHECK (length(outcome) <= 1000),
  opened_by     uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  closed_by     uuid REFERENCES users(id),
  closed_at     timestamptz,
  CHECK (status = 'open' OR outcome IS NOT NULL),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id)
);

CREATE TABLE investigation_notes (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  investigation_id  uuid NOT NULL,
  note              text NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 2000),
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, investigation_id) REFERENCES investigations (tenant_id, id)
);
CREATE INDEX investigation_notes_inv ON investigation_notes (tenant_id, investigation_id, created_at);

-- ---------- alerts ----------
CREATE TABLE risk_alerts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  rule_code         text NOT NULL,
  severity          text NOT NULL CHECK (severity IN ('low','medium','high')),
  subject_key       text NOT NULL CHECK (length(subject_key) BETWEEN 1 AND 200), -- e.g. outlet:<id>:product:<id>
  period_start      date NOT NULL,
  period_end        date NOT NULL CHECK (period_end >= period_start),
  outlet_id         uuid,
  title             text NOT NULL CHECK (length(title) <= 200),
  evidence          jsonb NOT NULL DEFAULT '{}',   -- the numbers behind the alert, frozen when it was raised
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','resolved','dismissed')),
  status_note       text CHECK (length(status_note) <= 1000),
  status_by         uuid REFERENCES users(id),
  status_at         timestamptz,
  investigation_id  uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('resolved','dismissed') OR status_note IS NOT NULL),
  CHECK (status <> 'investigating' OR investigation_id IS NOT NULL),
  UNIQUE (tenant_id, rule_code, subject_key, period_start),   -- never the same alert twice
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, rule_code) REFERENCES risk_rules (tenant_id, code),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  FOREIGN KEY (tenant_id, investigation_id) REFERENCES investigations (tenant_id, id)
);
CREATE INDEX risk_alerts_status ON risk_alerts (tenant_id, status, created_at DESC);
CREATE INDEX risk_alerts_outlet ON risk_alerts (tenant_id, outlet_id);

-- Status only moves forward: open → investigating → resolved / dismissed (or open → resolved / dismissed).
CREATE FUNCTION risk_alerts_guard() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'open' AND NEW.status IN ('investigating','resolved','dismissed'))
    OR (OLD.status = 'investigating' AND NEW.status IN ('resolved','dismissed'))) THEN
    RAISE EXCEPTION 'RISK_ALERT_STATUS_CHANGE';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER risk_alerts_guard BEFORE UPDATE ON risk_alerts FOR EACH ROW EXECUTE FUNCTION risk_alerts_guard();

-- ---------- risk score per outlet (derived, rewritten on every run) ----------
CREATE TABLE outlet_risk_scores (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  outlet_id    uuid NOT NULL,
  score        int NOT NULL CHECK (score BETWEEN 0 AND 100),
  open_alerts  int NOT NULL DEFAULT 0,
  high_alerts  int NOT NULL DEFAULT 0,
  computed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, outlet_id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id)
);

-- ---------- permissions: Head Office and Area Manager only, never outlet-side roles ----------
UPDATE roles SET permissions = array_append(permissions, 'risk.view')
WHERE code = 'area_manager' AND NOT 'risk.view' = ANY(permissions);
UPDATE roles SET permissions = array_append(permissions, 'risk.investigate')
WHERE code = 'area_manager' AND NOT 'risk.investigate' = ANY(permissions);
UPDATE roles SET permissions = array_remove(array_remove(permissions, 'risk.view'), 'risk.investigate')
WHERE code IN ('franchise_owner','outlet_manager','cart_operator')
  AND (permissions && ARRAY['risk.view','risk.investigate']);

-- ---------- grants, RLS, audit ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['risk_rules','risk_alerts','investigations','investigation_notes','outlet_risk_scores'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_rows ON %I TO erp_app USING (tenant_id = current_tenant_id() AND app_user_can('risk.view'))
                    WITH CHECK (tenant_id = current_tenant_id() AND app_user_can('risk.view'))$p$, t);
    EXECUTE format('CREATE POLICY platform_all ON %I TO erp_platform USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    EXECUTE format('GRANT SELECT ON %I TO erp_platform', t);
    IF t <> 'outlet_risk_scores' THEN
      EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t || '_audit', t);
    END IF;
  END LOOP;
END $$;
GRANT UPDATE (enabled, threshold, severity, updated_by, updated_at) ON risk_rules TO erp_app;
GRANT UPDATE (status, status_note, status_by, status_at, investigation_id) ON risk_alerts TO erp_app;
GRANT UPDATE (status, outcome, closed_by, closed_at) ON investigations TO erp_app;
GRANT UPDATE (score, open_alerts, high_alerts, computed_at) ON outlet_risk_scores TO erp_app;
