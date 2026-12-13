-- Freeze each month's personnel roster independently of the current employee directory.
-- Existing collection/payment rows are not modified or deleted.
ALTER TABLE employees ADD COLUMN archived_at TEXT;

-- Recover archive dates from the append-only audit log where available. Older archived
-- rows without an archive event use updated_at as the best available historical marker.
UPDATE employees
SET archived_at = COALESCE(
  (
    SELECT MAX(a.created_at)
    FROM audit_log a
    WHERE a.entity_type='employee'
      AND a.entity_id=employees.id
      AND a.action='EMPLOYEE_ARCHIVED'
      AND NOT EXISTS (
        SELECT 1 FROM audit_log r
        WHERE r.entity_type='employee'
          AND r.entity_id=employees.id
          AND r.action='EMPLOYEE_RESTORED'
          AND r.created_at>a.created_at
      )
  ),
  updated_at
)
WHERE active=0;

CREATE TABLE IF NOT EXISTS employee_month_roster (
  month_key TEXT NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  force_no TEXT NOT NULL,
  name TEXT NOT NULL,
  rank TEXT NOT NULL CHECK (rank IN ('DD', 'AD', 'INSP', 'SI', 'ASI', 'SGT', 'CPL')),
  living_status TEXT NOT NULL CHECK (living_status IN ('IN', 'OUT', 'UNSET')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (month_key, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_employee_month_roster_month ON employee_month_roster(month_key, rank, force_no);

-- Preserve the employee identity already attached to every existing monthly collection.
INSERT OR IGNORE INTO employee_month_roster
  (month_key, employee_id, force_no, name, rank, living_status)
SELECT c.month_key, e.id, e.force_no, e.name, c.rank_snapshot, c.living_status_snapshot
FROM monthly_collections c
JOIN employees e ON e.id=c.employee_id;
