-- Crypto top-ups before a payment processor exists: one row per purchase,
-- identified on-chain by its memo. Amounts are stroops (1 XLM = 1e7) so no
-- float ever decides whether a customer is credited.

CREATE TABLE IF NOT EXISTS invoices (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  memo           TEXT NOT NULL,
  credits        INTEGER NOT NULL CHECK (credits > 0),
  asset          TEXT NOT NULL DEFAULT 'XLM',
  address        TEXT NOT NULL,
  amount_stroops BIGINT NOT NULL CHECK (amount_stroops > 0),
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'refunded')),
  tx_hash        TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL,
  paid_at        TIMESTAMPTZ
);

-- A memo maps to at most one live invoice; one transaction pays at most once.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_invoices_memo_pending
  ON invoices(memo) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_invoices_tx
  ON invoices(tx_hash) WHERE tx_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_org ON invoices(org_id, created_at DESC);
