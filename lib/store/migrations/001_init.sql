CREATE TABLE orgs (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  plan        TEXT NOT NULL DEFAULT 'free',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- key_id is NOT NULL so that usage_daily's primary key is meaningful; rows that
-- belong to no key (anonymous traffic, org-level grants) use the empty string.
CREATE TABLE api_keys (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL UNIQUE,
  last4        TEXT NOT NULL,
  hash         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at   TIMESTAMPTZ,
  rotated_from TEXT,
  grace_until  TIMESTAMPTZ
);

CREATE INDEX idx_api_keys_org ON api_keys(org_id);
CREATE INDEX idx_api_keys_status ON api_keys(status);

CREATE TABLE ledger (
  id         BIGSERIAL PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  key_id     TEXT,
  kind       TEXT NOT NULL CHECK (kind IN ('grant', 'debit', 'adjust')),
  delta      INTEGER NOT NULL,
  endpoint   TEXT,
  cost       INTEGER,
  request_id TEXT,
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_ledger_org ON ledger(org_id);
CREATE INDEX idx_ledger_org_created ON ledger(org_id, created_at DESC);
CREATE UNIQUE INDEX idx_ledger_request ON ledger(request_id) WHERE request_id IS NOT NULL;

CREATE TABLE usage_daily (
  org_id   TEXT NOT NULL,
  key_id   TEXT NOT NULL DEFAULT '',
  day      DATE NOT NULL,
  endpoint TEXT NOT NULL,
  calls    BIGINT NOT NULL DEFAULT 0,
  credits  BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, key_id, day, endpoint)
);

CREATE TABLE anon_daily (
  ip_hash TEXT NOT NULL,
  day     DATE NOT NULL,
  credits BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, day)
);
