-- STAFF NOTES — «ملاحظات الفريق» (admin redesign, owner approval 2026-12-14; DECISIONS row 403;
-- worker/routes/adminStaffNotes.ts, src/components/adminKit/StaffNotes.tsx).
--
-- A short note a member of the admin staff writes about a customer, a support ticket, an order chat, a trade-in,
-- a price report or a review. Admin staff only (assistants included); never shown to a customer or a merchant.
--
--   subject_type  what the note is about (the CHECK below is the whole list)
--   subject_id    that thing's id, as the admin screens name it (text: users and tickets are TEXT ids, reviews and
--                 price reports are numbers — both stored as their text)
--   body          1..2000 characters, trimmed by the route
--   author_id     the staff user who wrote it. No foreign key, like the other staff marks (order_delivery_marks): a
--                 note outlives a deleted account, and the reader joins users for the name.
--   edited_at     set when the author edits it (the author only, within 24 hours of created_at — the route's rule)
--   deleted_at    a soft delete (the author or the owner); a deleted note is never listed again but stays for the
--                 audit trail, which also keeps the previous text of every edit and delete (audit_log staff_note.*)
--
-- A new table: every reader tolerates its absence (GET answers an empty list, writes answer 503
-- STAFF_NOTES_NOT_READY), so a Worker deployed ahead of this file never breaks a screen.

CREATE TABLE IF NOT EXISTS staff_notes (
  id TEXT PRIMARY KEY,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('user','ticket','chat','trade_in','price_report','review')),
  subject_id TEXT NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 120),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  author_id TEXT NOT NULL CHECK (length(author_id) BETWEEN 1 AND 120),
  created_at TEXT NOT NULL,
  edited_at TEXT,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_staff_notes_subject ON staff_notes(subject_type, subject_id, created_at);
