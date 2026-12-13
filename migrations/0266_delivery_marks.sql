-- WHO MARKED IT DELIVERED, AND WHETHER THE OWNER STILL HAS TO CONFIRM IT (owner decision D39, 2026-12-13;
-- DECISIONS row 396; worker/lib/deliveryMarks.ts).
--
-- order_delivery_marks  one row each time a person moves an order into «تم التوصيل» through an admin door (the
--                       status dropdown, the stage panel and the board on it). The courier sync and the sweeps write
--                       none: they are not a person.
--   actor_id            who clicked.
--   marked_at           when they clicked (UTC ISO). The order's own delivered_at is unchanged by this table: the
--                       click stays the delivery time, and the owner's confirmation never re-stamps it.
--   self_benefit        1 when the clicker is not the owner and the order pays them: they are an employee with a
--                       wage profile, they already hold a wage row on the order, or they fund a lot the order's
--                       units came from. While the order's LATEST mark is self_benefit = 1 and unconfirmed, the
--                       clicker's own wage rows and investor results on that order are held ('self_marked'): the
--                       amounts stay exactly what they are, they are only not withdrawable until the owner confirms
--                       (the same two-person rule a refund to the approver's own account uses).
--   confirmed_by/at     the owner's confirmation. Filled ONCE, from NULL, and nothing else on the row ever changes.
--
-- Append-only: the triggers below refuse any other UPDATE and every DELETE. A new table, so its triggers ship in
-- the same file (nothing older writes to it). Every reader tolerates its absence: no table, no hold — exactly the
-- old rule. Comments use `--` only.

CREATE TABLE IF NOT EXISTS order_delivery_marks (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 120),
  marked_at TEXT NOT NULL,
  self_benefit INTEGER NOT NULL DEFAULT 0 CHECK (self_benefit IN (0, 1)),
  confirmed_by TEXT,
  confirmed_at TEXT,
  CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_order_delivery_marks_order ON order_delivery_marks(order_id);
CREATE INDEX IF NOT EXISTS idx_order_delivery_marks_open ON order_delivery_marks(self_benefit, confirmed_at);

-- Only one change is ever allowed: the owner's confirmation, once, onto an unconfirmed self-benefit mark.
CREATE TRIGGER IF NOT EXISTS order_delivery_marks_no_update BEFORE UPDATE ON order_delivery_marks
WHEN OLD.confirmed_at IS NOT NULL OR OLD.self_benefit <> 1
  OR NEW.id IS NOT OLD.id OR NEW.order_id IS NOT OLD.order_id OR NEW.actor_id IS NOT OLD.actor_id
  OR NEW.marked_at IS NOT OLD.marked_at OR NEW.self_benefit IS NOT OLD.self_benefit
  OR NEW.confirmed_by IS NULL OR NEW.confirmed_at IS NULL
BEGIN SELECT RAISE(ABORT, 'Delivery marks are append-only'); END;
CREATE TRIGGER IF NOT EXISTS order_delivery_marks_no_delete BEFORE DELETE ON order_delivery_marks
BEGIN SELECT RAISE(ABORT, 'Delivery marks are append-only'); END;
