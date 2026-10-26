-- Private, content-free delivery queue. Triggers make enqueueing atomic with
-- accepting a contribution; no older contributions are backfilled.
CREATE TABLE IF NOT EXISTS notification_outbox (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN ('submission', 'review', 'test')),
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'skipped', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER,
  sent_at TEXT,
  last_error_code TEXT,
  UNIQUE (event_type, event_id)
);
CREATE INDEX IF NOT EXISTS notification_outbox_delivery ON notification_outbox(status, next_attempt_at, created_at);
CREATE INDEX IF NOT EXISTS notification_outbox_history ON notification_outbox(event_type, created_at);

CREATE TRIGGER IF NOT EXISTS submissions_notification
AFTER INSERT ON submissions WHEN NEW.status = 'pending' BEGIN
  INSERT INTO notification_outbox (id, event_type, event_id, created_at)
    VALUES ('submission:' || NEW.id, 'submission', NEW.id, NEW.created_at);
END;
CREATE TRIGGER IF NOT EXISTS reviews_notification
AFTER INSERT ON community_reviews WHEN NEW.status = 'pending' BEGIN
  INSERT INTO notification_outbox (id, event_type, event_id, created_at)
    VALUES ('review:' || NEW.id, 'review', NEW.id, NEW.created_at);
END;
