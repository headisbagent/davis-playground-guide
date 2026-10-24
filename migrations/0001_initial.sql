-- Public catalog only. Never import notebook backups into this database.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS playgrounds (
  id TEXT PRIMARY KEY,
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('add', 'edit', 'remove')),
  target_id TEXT REFERENCES playgrounds(id),
  base_version INTEGER,
  changes_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(changes_json)),
  reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  decision_note TEXT,
  decision_token TEXT UNIQUE,
  before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json TEXT CHECK (after_json IS NULL OR json_valid(after_json)),
  CHECK ((kind = 'add' AND target_id IS NULL AND base_version IS NULL)
    OR (kind IN ('edit', 'remove') AND target_id IS NOT NULL AND base_version >= 1))
);
CREATE INDEX IF NOT EXISTS submissions_status_created ON submissions(status, created_at);

-- A salted HMAC identifies each hourly bucket. Raw IP addresses are never stored.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_id TEXT PRIMARY KEY,
  hits INTEGER NOT NULL CHECK (hits >= 1),
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_expiry ON rate_limits(expires_at);
