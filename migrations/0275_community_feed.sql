-- Dates are UTC SQLite datetimes. Install the release switch last so a
-- partially migrated database stays chronological until everything is ready.
CREATE TABLE IF NOT EXISTS community_feed_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  personalized INTEGER NOT NULL CHECK(personalized IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS community_feed_hidden (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id,post_id)
);
CREATE INDEX IF NOT EXISTS feed_hidden_post ON community_feed_hidden(post_id);

-- Only a short ordered list of references, never a cached card.
CREATE TABLE IF NOT EXISTS community_feed_pages (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  version TEXT NOT NULL,
  items TEXT NOT NULL,
  mode TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS feed_pages_expiry ON community_feed_pages(created_at);
CREATE INDEX IF NOT EXISTS feed_pages_subject ON community_feed_pages(subject,created_at DESC);

-- A delivery is not a view. No text, fingerprints, IPs or guest metrics.
CREATE TABLE IF NOT EXISTS community_feed_exposures (
  token TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  arm TEXT NOT NULL CHECK(arm IN ('control','ranked')),
  version TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  impression_at TEXT, detail_at TEXT, photo_at TEXT, share_at TEXT,
  video_id TEXT, video_ms INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0,
  finished INTEGER NOT NULL DEFAULT 0, replayed INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0,
  saved_at TEXT, hidden_at TEXT, reported_at TEXT, load_ms INTEGER
);
CREATE INDEX IF NOT EXISTS feed_viewer_recent ON community_feed_exposures(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS feed_post_recent ON community_feed_exposures(post_id,created_at DESC);
CREATE INDEX IF NOT EXISTS feed_attribution ON community_feed_exposures(user_id,post_id,created_at DESC);
CREATE INDEX IF NOT EXISTS feed_expiry ON community_feed_exposures(created_at);
CREATE INDEX IF NOT EXISTS feed_recent_likes ON community_likes(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS feed_material_posts ON community_posts(material_product_id,published_at DESC,id DESC)
  WHERE state='published' AND visibility='public' AND admin_hidden_at IS NULL AND material_product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS feed_printer_posts ON community_posts(printer_product_id,published_at DESC,id DESC)
  WHERE state='published' AND visibility='public' AND admin_hidden_at IS NULL AND printer_product_id IS NOT NULL;

-- Only a real change earns credit. Reassigning a saved post to a collection
-- is an UPDATE. An impression can arrive a few seconds after the save.
CREATE TRIGGER IF NOT EXISTS feed_saved AFTER INSERT ON community_saves BEGIN
  UPDATE community_feed_exposures SET saved_at=COALESCE(saved_at,CURRENT_TIMESTAMP)
  WHERE token=(SELECT token FROM community_feed_exposures
    WHERE user_id=NEW.user_id AND post_id=NEW.post_id AND created_at>=datetime('now','-25 hours')
    ORDER BY created_at DESC,rowid DESC LIMIT 1);
END;
CREATE TRIGGER IF NOT EXISTS feed_reported AFTER INSERT ON community_reports WHEN NEW.target_type='post' BEGIN
  UPDATE community_feed_exposures SET reported_at=CURRENT_TIMESTAMP
  WHERE token=(SELECT token FROM community_feed_exposures
    WHERE user_id=NEW.reporter_id AND post_id=NEW.target_id AND created_at>=datetime('now','-25 hours')
    ORDER BY created_at DESC,rowid DESC LIMIT 1);
END;
CREATE TRIGGER IF NOT EXISTS feed_hidden AFTER INSERT ON community_feed_hidden BEGIN
  UPDATE community_feed_exposures SET hidden_at=COALESCE(hidden_at,CURRENT_TIMESTAMP)
  WHERE token=(SELECT token FROM community_feed_exposures
    WHERE user_id=NEW.user_id AND post_id=NEW.post_id AND created_at>=datetime('now','-25 hours')
    ORDER BY created_at DESC,rowid DESC LIMIT 1);
END;

-- Activate for eligible members. Replays keep any explicit rollback or split.
INSERT OR IGNORE INTO admin_settings(key,value)
VALUES ('communityFeedExperiment','{"enabled":true,"rankedPercent":100}');
