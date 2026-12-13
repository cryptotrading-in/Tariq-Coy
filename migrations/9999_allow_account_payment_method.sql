-- Allow the Collection Receive flow to save the two supported methods.
-- Keep all existing receipt rows and dependent receipt-event references intact.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE payments_new (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL UNIQUE REFERENCES monthly_collections(id) ON DELETE RESTRICT,
  amount REAL NOT NULL CHECK (amount >= 0),
  payment_date TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'Cash' CHECK (payment_method IN ('Cash', 'Account', 'Bank Transfer', 'Other')),
  received_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO payments_new (id, collection_id, amount, payment_date, payment_method, received_by, notes, created_at)
SELECT id, collection_id, amount, payment_date, payment_method, received_by, notes, created_at
FROM payments;

DROP TABLE payments;
ALTER TABLE payments_new RENAME TO payments;
