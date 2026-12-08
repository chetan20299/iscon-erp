-- Phase 7 reports: new permission to download report exports (CSV / Excel).
-- No new tables: reports read existing tables through RLS. Every role that can view reports may also export them;
-- a Brand Admin can take it away per role.
UPDATE roles SET permissions = array_append(permissions, 'reports.export')
WHERE 'reports.view' = ANY(permissions) AND NOT 'reports.export' = ANY(permissions);
