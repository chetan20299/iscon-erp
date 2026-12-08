-- Error log retention: error_logs (0018) only ever grew, because no app role may DELETE from it.
--
--   * prune_error_logs(): deletes error_logs rows older than 90 days and returns how many. SECURITY DEFINER, so it
--     runs as the migration owner (the table owner, which RLS does not apply to). It touches error_logs and nothing
--     else; the 90 days are fixed in the body, the caller cannot widen it.
--   * Only erp_platform may run it (the daily /api/cron/reminders job connects as erp_platform). erp_app and
--     erp_platform still have no direct DELETE on error_logs.

CREATE FUNCTION prune_error_logs() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE n int;
BEGIN
  DELETE FROM public.error_logs WHERE created_at < now() - interval '90 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

REVOKE EXECUTE ON FUNCTION prune_error_logs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_error_logs() TO erp_platform;
