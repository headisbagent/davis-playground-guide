-- Only moderators can create these metadata-free JPEGs. Drafts stay private.
CREATE TABLE IF NOT EXISTS moderator_media (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  playground_id TEXT REFERENCES playgrounds(id),
  jpeg BLOB NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 358400 AND length(jpeg) = byte_length),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 2048),
  height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 2048),
  alt TEXT NOT NULL CHECK (length(alt) <= 240),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  published_at TEXT,
  CHECK ((status = 'draft' AND playground_id IS NULL AND published_at IS NULL)
    OR (status = 'published' AND playground_id IS NOT NULL AND published_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS moderator_media_submission ON moderator_media(submission_id, status, created_at, id);
