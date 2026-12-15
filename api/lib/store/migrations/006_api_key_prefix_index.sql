-- Auth looks up api_keys by prefix on every authenticated request; there
-- was no index on prefix (org/status only), so that lookup degrades to a
-- sequential scan as the key table grows.
CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys (prefix);
