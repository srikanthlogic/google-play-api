-- App listing history in Postgres (was per-machine .data/*.jsonl).
-- Two Fly machines each had their own ephemeral snapshot files, so history
-- fragmented by machine and reset cold-start on every restart. Snapshots
-- are now shared durable state like the ledger.
CREATE TABLE IF NOT EXISTS app_history_snapshots (
  id         BIGSERIAL PRIMARY KEY,
  app_id     TEXT NOT NULL,
  country    TEXT NOT NULL DEFAULT 'US',
  lang       TEXT NOT NULL DEFAULT 'en',
  snapshot   JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_app_history_app ON app_history_snapshots (app_id, country, lang, created_at);
