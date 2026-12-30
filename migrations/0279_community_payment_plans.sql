-- Existing quotes remain fully prepaid. Never reprice past orders or holds.
ALTER TABLE community_offers ADD COLUMN payment_plan TEXT NOT NULL DEFAULT 'full'
  CHECK (payment_plan IN ('full','half','direct'));

UPDATE admin_settings SET value = '170'
 WHERE key IN ('communityFeeRequestPercentX100','communityFeeStorePercentX100');
UPDATE admin_settings SET value = '0' WHERE key = 'communityFeeMinIqd';

-- Keyset pagination for the public board and the customer's own history.
CREATE INDEX IF NOT EXISTS idx_community_requests_public_page
  ON community_requests(created_at DESC, id DESC) WHERE visibility = 'public';
CREATE INDEX IF NOT EXISTS idx_community_requests_customer_page
  ON community_requests(customer_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_community_orders_customer_page
  ON community_orders(customer_id, created_at DESC, id DESC);
