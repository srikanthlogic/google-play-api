-- #404: the grace-expired key sweep flips lapsed rows to status='revoked', and
-- the reason has to survive that flip. GET /v2/me/keys reports a lapsed
-- rotation grace window as `expired` (a different thing from a customer
-- revoke), and auth keeps answering 401 KEY_EXPIRED for those rows instead of
-- 403 KEY_REVOKED. NULL means the row was never revoked, or a human/operator
-- revoked it.

ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS revoked_reason TEXT;

-- The sweep scans for active rows whose grace window has lapsed; the partial
-- index keeps that off a full scan of the key table as it grows.
CREATE INDEX IF NOT EXISTS idx_api_keys_active_grace
  ON api_keys (grace_until) WHERE status = 'active';
