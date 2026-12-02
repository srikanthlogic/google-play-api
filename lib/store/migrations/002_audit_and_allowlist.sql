-- M3 schema decisions that arrived after 001: per-key network pinning and an
-- append-only audit trail for key lifecycle events. Both are additive, so they
-- apply to an existing database without a data migration.

ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS ip_allowlist JSONB;

CREATE INDEX IF NOT EXISTS idx_api_keys_org_status ON api_keys(org_id, status);

CREATE TABLE IF NOT EXISTS audit_events (
  id         BIGSERIAL PRIMARY KEY,
  org_id     TEXT REFERENCES orgs(id) ON DELETE CASCADE,
  key_id     TEXT,
  actor      TEXT NOT NULL DEFAULT 'system',
  action     TEXT NOT NULL,
  target     TEXT,
  meta       JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_events_org_created
  ON audit_events(org_id, created_at DESC);
