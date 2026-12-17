-- Additive Runway Duties storage. Existing employee, leave, collection and rate data is untouched.
CREATE TABLE IF NOT EXISTS runway_duties (
  id TEXT PRIMARY KEY,
  duty_no INTEGER NOT NULL UNIQUE,
  start_date TEXT NOT NULL UNIQUE,
  end_date TEXT NOT NULL,
  include_insp INTEGER NOT NULL DEFAULT 0 CHECK (include_insp IN (0,1)),
  created_by TEXT REFERENCES app_users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_runway_duties_dates ON runway_duties(start_date, end_date);

CREATE TABLE IF NOT EXISTS runway_duty_assignments (
  id TEXT PRIMARY KEY,
  duty_id TEXT NOT NULL REFERENCES runway_duties(id) ON DELETE CASCADE,
  slot_key TEXT NOT NULL CHECK (slot_key IN ('senior','junior_1','junior_2','junior_3','insp')),
  slot_label TEXT NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  original_employee_id TEXT REFERENCES employees(id),
  leave_declared INTEGER NOT NULL DEFAULT 0 CHECK (leave_declared IN (0,1)),
  leave_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(duty_id, slot_key)
);
CREATE INDEX IF NOT EXISTS idx_runway_assignments_employee ON runway_duty_assignments(employee_id);
CREATE INDEX IF NOT EXISTS idx_runway_assignments_duty ON runway_duty_assignments(duty_id);

CREATE TABLE IF NOT EXISTS runway_duty_skips (
  id TEXT PRIMARY KEY,
  duty_id TEXT NOT NULL REFERENCES runway_duties(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  slot_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_runway_skips_employee ON runway_duty_skips(employee_id);
