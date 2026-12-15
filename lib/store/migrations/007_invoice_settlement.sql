-- Invoice settlement truth (0.0.4): record what the customer actually sent and
-- how much of it exceeded the invoice amount. Before this, an overpayment was
-- credited once and the excess vanished from the record, and an underpayment
-- left no trace except a watcher log line.

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS received_stroops BIGINT NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS excess_stroops BIGINT NOT NULL DEFAULT 0;

-- Backfill paid invoices: a paid row paid its amount, and any excess was
-- unknown at the time (no column existed), so received = amount and excess = 0.
UPDATE invoices SET received_stroops = amount_stroops WHERE status = 'paid' AND received_stroops = 0;
