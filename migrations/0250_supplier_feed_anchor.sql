-- SUPPLIER FEED — THE OWNER-APPROVED ANCHOR (2026-12-01, security review follow-up; DECISIONS row 378;
-- worker/lib/supplierFeed/).
--
-- 0247's guard held a supplier price only when it fell below HALF of the last price seen, and the
-- last price moved with every accepted price: 100 → 55 → 30 → 16 passed step by step, and the first
-- read had no reference at all. The guard's reference is now a price the OWNER approved:
--
-- supplier_feed_links.anchor_feed_price_iqd  the supplier price (whole IQD, before the link's discount)
--                      the owner approved. The sync follows rises and drops of at most
--                      pricing_engine_control.max_drop_pct (default 30) below it; a deeper drop is held
--                      (`price_held`, the old price stays) until the owner re-links with a new anchor.
--                      NULL = no approved level yet: the sync writes no price (`needs_anchor`), stock
--                      only — unless the product's published price was set by a person (not by this
--                      sync), in which case that price + the discount becomes the anchor, audited.
--                      `last_feed_price_iqd` stays what the supplier last showed (the owner's screen);
--                      it is no longer the guard's reference.
-- anchor_source        'owner' (PUT …/links/:id with anchor_iqd) | 'published' (the product's
--                      human-set published price + the discount, at link time or on the first sync).
-- anchor_set_by        the user who approved it, or 'system:supplier-feed' for the first-sync default.
-- anchor_set_at        when.
--
-- ADDITIVE ONLY: four nullable columns. Not re-runnable (ALTER; wrangler runs each file once).
-- DEPLOY-AHEAD: a database without them reads every anchor as absent, so the sync writes no price
-- (fails closed) and a link write answers 503 SUPPLIER_FEED_NOT_INSTALLED. Comments use `--` only.

ALTER TABLE supplier_feed_links ADD COLUMN anchor_feed_price_iqd INTEGER CHECK (anchor_feed_price_iqd IS NULL OR (anchor_feed_price_iqd > 0 AND anchor_feed_price_iqd <= 1000000000));
ALTER TABLE supplier_feed_links ADD COLUMN anchor_source TEXT CHECK (anchor_source IS NULL OR anchor_source IN ('owner', 'published'));
ALTER TABLE supplier_feed_links ADD COLUMN anchor_set_by TEXT CHECK (anchor_set_by IS NULL OR length(anchor_set_by) <= 120);
ALTER TABLE supplier_feed_links ADD COLUMN anchor_set_at TEXT;
