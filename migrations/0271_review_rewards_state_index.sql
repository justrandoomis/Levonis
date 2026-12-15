-- THE GIFT-QUEUE BADGE'S INDEX (admin redesign round 2, 2026-12-15; DECISIONS row 403 addendum).
--
-- GET /api/reviews/admin/badge counts the reviews waiting for a gift / reward decision
-- (review_rewards.state = 'submitted') for the admin sidebar, polled once a minute by every open admin tab.
-- review_rewards had no index on `state` (0003 made only the primary key and the UNIQUE review_id; 0228 the
-- partial redeem_code index), so that count — and the gift queue's state tabs — read the whole table each time.
--
-- An index only: no table, column or row changes, nothing to backfill, and every reader works without it
-- (a Worker deployed ahead of this file only scans). IF NOT EXISTS, so a re-run is a no-op.

CREATE INDEX IF NOT EXISTS idx_review_rewards_state ON review_rewards(state);
