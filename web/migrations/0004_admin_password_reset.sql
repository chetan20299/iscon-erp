-- Lets a tenant admin set a new temporary password for a staff member.
-- Only for users whose ONLY membership is in the current tenant, so one business can never
-- take over an account that also has access to another business (or a Super Admin).
CREATE FUNCTION admin_reset_password(p_user_id uuid, p_password_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF current_tenant_id() IS NULL THEN RAISE EXCEPTION 'tenant context required'; END IF;
  IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND is_platform_admin) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE user_id = p_user_id AND tenant_id = current_tenant_id()) THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM memberships WHERE user_id = p_user_id AND tenant_id <> current_tenant_id()) THEN RETURN false; END IF;
  UPDATE users SET password_hash = p_password_hash, must_change_password = true, password_changed_at = now() WHERE id = p_user_id;
  UPDATE sessions SET revoked_at = now() WHERE user_id = p_user_id AND revoked_at IS NULL;
  INSERT INTO audit_logs (tenant_id, user_id, action, entity, entity_id)
  VALUES (current_tenant_id(), current_app_user_id(), 'auth.password_reset_by_admin', 'users', p_user_id::text);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION admin_reset_password(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_reset_password(uuid, text) TO erp_app;
