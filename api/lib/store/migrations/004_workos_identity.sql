-- SaaS milestone: WorkOS identity mapping.
-- WorkOS is the system of record for credentials/sessions; these tables only
-- map WorkOS principals onto our orgs and bound signup farming. No emails or
-- passwords are stored here (PII minimization).

ALTER TABLE orgs ADD COLUMN IF NOT EXISTS workos_org_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orgs_workos_org ON orgs(workos_org_id) WHERE workos_org_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS org_members (
  workos_user_id TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  role           TEXT NOT NULL DEFAULT 'owner',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_org_members_org ON org_members(org_id);

-- Signup-farm velocity: how many orgs were provisioned from one client IP
-- per UTC day (IP stored only as the same HMAC hash anonymous metering uses).
CREATE TABLE IF NOT EXISTS provision_daily (
  ip_hash TEXT NOT NULL,
  day     DATE NOT NULL,
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, day)
);
