-- Derived data. No product FK or cascade into a version being served. Current
-- visibility, image bindings and selectors are joined again after matching.
CREATE TABLE IF NOT EXISTS visual_control (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  active TEXT,
  previous TEXT,
  pending TEXT,
  dirty INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER NOT NULL DEFAULT 0,
  probe_after TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO visual_control (singleton) VALUES (1);

CREATE TABLE IF NOT EXISTS visual_versions (
  version TEXT PRIMARY KEY,
  processing TEXT NOT NULL,
  settings TEXT NOT NULL,
  namespace TEXT NOT NULL,
  automatic INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'building' CHECK (state IN ('building', 'ready')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  -- Cursor for both first publication and restoring a cold CPU process.
  loaded INTEGER NOT NULL DEFAULT 0,
  after_digest TEXT NOT NULL DEFAULT '',
  total INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE TABLE IF NOT EXISTS visual_images (
  version TEXT NOT NULL REFERENCES visual_versions(version) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  image_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  option_value_id TEXT NOT NULL,
  color_id TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  etag TEXT,
  digest TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  PRIMARY KEY (version, product_id, origin, image_id)
);
CREATE INDEX IF NOT EXISTS visual_candidates ON visual_images(version, digest, product_id);
CREATE INDEX IF NOT EXISTS visual_source ON visual_images(version, object_key);
CREATE INDEX IF NOT EXISTS visual_work ON visual_images(version, attempts, object_key) WHERE digest IS NULL;

-- Current object identity across builds. Feature bodies live only in R2_PRIVATE.
CREATE TABLE IF NOT EXISTS visual_files (
  object_key TEXT PRIMARY KEY,
  etag TEXT NOT NULL,
  digest TEXT NOT NULL
);

-- Only queue work. Batches and imports coalesce into one change signal. The
-- first build is an explicit admin action. A periodic diff also covers missed
-- signals, selector visibility, completeness holds and metadata corrections.
CREATE TRIGGER IF NOT EXISTS visual_new_photo AFTER INSERT ON product_images
BEGIN
  UPDATE visual_control SET dirty = 1 WHERE singleton = 1 AND dirty = 0 AND active IS NOT NULL;
END;
CREATE TRIGGER IF NOT EXISTS visual_changed_photo AFTER UPDATE OF
    product_id,url,r2_key,quarantined,option_value_id,color_id,variant_id ON product_images
WHEN OLD.product_id IS NOT NEW.product_id OR OLD.url IS NOT NEW.url OR OLD.r2_key IS NOT NEW.r2_key
  OR OLD.quarantined IS NOT NEW.quarantined OR OLD.option_value_id IS NOT NEW.option_value_id
  OR OLD.color_id IS NOT NEW.color_id OR OLD.variant_id IS NOT NEW.variant_id
BEGIN
  UPDATE visual_control SET dirty = 1 WHERE singleton = 1 AND dirty = 0 AND active IS NOT NULL;
END;
CREATE TRIGGER IF NOT EXISTS visual_removed_photo AFTER DELETE ON product_images
BEGIN
  UPDATE visual_control SET dirty = 1 WHERE singleton = 1 AND dirty = 0 AND active IS NOT NULL;
END;
-- UPDATE OF also tolerates an older products table without light_image.
-- An unchanged assignment can request a harmless reconciliation. It never
-- publishes a replacement unless the set of eligible sources has changed.
CREATE TRIGGER IF NOT EXISTS visual_changed_product AFTER UPDATE OF status,images,light_image ON products
BEGIN
  UPDATE visual_control SET dirty = 1 WHERE singleton = 1 AND dirty = 0 AND active IS NOT NULL;
END;
CREATE TRIGGER IF NOT EXISTS visual_new_product AFTER INSERT ON products
BEGIN
  UPDATE visual_control SET dirty = 1 WHERE singleton = 1 AND dirty = 0 AND active IS NOT NULL;
END;
CREATE TRIGGER IF NOT EXISTS visual_removed_product AFTER DELETE ON products
BEGIN
  UPDATE visual_control SET dirty = 1 WHERE singleton = 1 AND dirty = 0 AND active IS NOT NULL;
END;
