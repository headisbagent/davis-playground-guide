-- Community publications are separate from private notebook visit records.
CREATE TABLE IF NOT EXISTS community_reviews (
  id TEXT PRIMARY KEY,
  playground_id TEXT NOT NULL REFERENCES playgrounds(id),
  display_name TEXT NOT NULL DEFAULT 'Anonymous visitor' CHECK (length(display_name) BETWEEN 1 AND 60),
  visited_at TEXT NOT NULL DEFAULT '',
  overall INTEGER CHECK (overall IS NULL OR overall BETWEEN 1 AND 5),
  fun INTEGER CHECK (fun IS NULL OR fun BETWEEN 1 AND 5),
  condition INTEGER CHECK (condition IS NULL OR condition BETWEEN 1 AND 5),
  shade INTEGER CHECK (shade IS NULL OR shade BETWEEN 1 AND 5),
  crowding TEXT NOT NULL DEFAULT 'unknown' CHECK (crowding IN ('unknown', 'quiet', 'comfortable', 'busy', 'packed')),
  child_ages_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(child_ages_json) AND json_type(child_ages_json) = 'array'),
  comment TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 1500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  consented_at TEXT NOT NULL,
  published_at TEXT,
  decided_at TEXT,
  decided_by TEXT,
  decision_note TEXT,
  decision_token TEXT UNIQUE,
  CHECK (overall IS NOT NULL OR length(trim(comment)) > 0),
  CHECK (status != 'approved' OR published_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS community_reviews_queue ON community_reviews(status, created_at);
CREATE INDEX IF NOT EXISTS community_reviews_published ON community_reviews(playground_id, status, published_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS community_review_decisions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  review_id TEXT NOT NULL REFERENCES community_reviews(id),
  action TEXT NOT NULL CHECK (action IN ('approve', 'reject', 'hide')),
  old_status TEXT NOT NULL CHECK (old_status IN ('pending', 'approved')),
  new_status TEXT NOT NULL CHECK (new_status IN ('approved', 'rejected')),
  decided_at TEXT NOT NULL,
  decided_by TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  CHECK ((action = 'approve' AND old_status = 'pending' AND new_status = 'approved')
    OR (action = 'reject' AND old_status = 'pending' AND new_status = 'rejected')
    OR (action = 'hide' AND old_status = 'approved' AND new_status = 'rejected'))
);
CREATE INDEX IF NOT EXISTS community_review_decisions_review ON community_review_decisions(review_id, sequence);

-- Moderator history is append-only, including when a published review is hidden.
CREATE TRIGGER IF NOT EXISTS community_review_decisions_no_update
BEFORE UPDATE ON community_review_decisions BEGIN
  SELECT RAISE(ABORT, 'Community review decision history is append-only');
END;
CREATE TRIGGER IF NOT EXISTS community_review_decisions_no_delete
BEFORE DELETE ON community_review_decisions BEGIN
  SELECT RAISE(ABORT, 'Community review decision history is append-only');
END;
