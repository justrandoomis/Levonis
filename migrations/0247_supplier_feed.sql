-- SUPPLIER FEED — a Levonis product that FOLLOWS another shop's price and stock
-- (owner, 2026-12-01; DECISIONS row 378; worker/lib/supplierFeed/).
--
-- The owner's words: «add https://alnashir.net/products.json … getex ups products [it show in and
-- out stock only so no quantity also make 5000 lower in price … ups 2kv online for 439000 so sell in
-- levonis is 434000 … but stock and price follow the main website link i provide]».
--
-- supplier_feed_links  one row per Levonis product that follows one variant of one product of a
--                      supplier's public Shopify catalogue (`/products.json`). The sync
--                      (worker/lib/supplierFeed/sync.ts, cron '10,40 * * * *') reads the link's
--                      collection (or the whole catalogue), and for each enabled link:
--                        price  = the supplier's price − discount_iqd, written through the V2
--                                 price-first («سعر بالدولار») writer as the product's one fixed
--                                 dollar point (the dinar figure rounds exactly as every V2 price);
--                        stock  = in_stock_units free units while the supplier says available,
--                                 0 (→ «غير متوفر») when it says sold out or the product is gone,
--                                 moved through the inventory ledger (adjust_in / adjust_out).
--                      `last_*` is what the last complete read saw (owner-only, never public).
--
-- products.stock_count_hidden  1 = the storefront card says «متوفر الآن» without a unit count
--                      (the supplier states in / out only, so any count would be invented). The
--                      link route sets it; nothing else reads it but the card projection.
--
-- ADDITIVE ONLY: one new table and its index, one new column with a default. RE-RUNNABLE except the
-- ALTER (wrangler runs each file once). DEPLOY-AHEAD: every reader tolerates the table's absence
-- (the sync and the routes answer `installed: false`) and the column's (absent reads as 0).
-- Comments use `--` only.

CREATE TABLE IF NOT EXISTS supplier_feed_links (
  product_id TEXT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('alnashir')),
  -- The supplier's product handle ([a-z0-9-]) and, when known, its numeric product and variant ids.
  handle TEXT NOT NULL CHECK (length(handle) BETWEEN 1 AND 255 AND handle NOT GLOB '*[^a-z0-9-]*'),
  feed_product_id TEXT CHECK (feed_product_id IS NULL OR (length(feed_product_id) BETWEEN 1 AND 20 AND feed_product_id NOT GLOB '*[^0-9]*')),
  -- The supplier's collection the sync reads instead of the whole catalogue ([a-z0-9_-]; NULL = the whole
  -- catalogue): one small page instead of several large ones, which the supplier's rate limit tolerates.
  collection TEXT CHECK (collection IS NULL OR (length(collection) BETWEEN 1 AND 255 AND collection NOT GLOB '*[^a-z0-9_-]*')),
  feed_variant_id TEXT CHECK (feed_variant_id IS NULL OR (length(feed_variant_id) BETWEEN 1 AND 20 AND feed_variant_id NOT GLOB '*[^0-9]*')),
  discount_iqd INTEGER NOT NULL DEFAULT 5000 CHECK (discount_iqd BETWEEN 0 AND 10000000),
  in_stock_units INTEGER NOT NULL DEFAULT 20 CHECK (in_stock_units BETWEEN 1 AND 1000),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_feed_price_iqd INTEGER,
  last_available INTEGER CHECK (last_available IS NULL OR last_available IN (0, 1)),
  last_price_iqd INTEGER,
  -- ok | missing | no_price | price_held | price_failed | stock_failed
  last_result TEXT CHECK (last_result IS NULL OR length(last_result) <= 40),
  last_synced_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_sfl_source ON supplier_feed_links(source, enabled);

ALTER TABLE products ADD COLUMN stock_count_hidden INTEGER NOT NULL DEFAULT 0;
