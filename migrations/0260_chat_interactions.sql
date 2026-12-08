-- CHAT INTERACTIONS — replies, edits, unsending, reactions, and a picture's size (owner, 2026-12-08;
-- DECISIONS row 390; worker/routes/chats.ts, docs/COMMUNITY_COMMERCE_CHAT.md).
--
-- NUMBERED 0260 ON PURPOSE: 0251-0256 belong to work that is written and not yet pushed. Wrangler
-- applies files by name, so a gap costs nothing and a later 0251 still runs.
--
-- chat_messages.reply_to_id  the line of the SAME thread this one answers. No REFERENCES: an ALTER cannot
--                      add one that SQLite will check without a rebuild, and the send route reads the
--                      target in this thread before it writes. A target that is gone reads as no quote.
-- edited_at            when its writer last changed the text (within CHAT_EDIT_WINDOW_MS of sending). What it
--                      said before is in chat_message_edits.
-- deleted_at           when its writer unsent it for both sides (within CHAT_UNSEND_WINDOW_MS). The row
--                      KEEPS its body and file_key — a dispute may need them — and every reader hides
--                      them: the thread, the lists, the searches and the file door. Staff who may read
--                      a store thread read-only are the one exception.
-- changed_at           set by an edit, an unsend and a reaction: what GET /:id/sync asks for besides the
--                      new lines. NULL for a line that never changed, which is almost all of them, so
--                      its index is partial.
-- media_w, media_h     a picture's or clip's size in pixels, as the SENDER's browser measured it. A layout
--                      hint (the bubble keeps its place while the file loads) and nothing else.
--
-- chat_reactions       one reaction per person per line. `chat_id` is copied from the line so a thread's
--                      reactions are deleted and counted without a join. The emoji list is the code's
--                      (packages/contracts/src/chatLive.ts CHAT_REACTIONS); the CHECK only bounds it.
--
-- chat_message_edits   every text an edit replaced, written in the edit's own batch: without it, editing a line to
--                      «.» and then unsending it left no trace of what was said. Evidence, read by the staff
--                      view of a store order's thread and by nothing else. It goes with its line.
--
-- support_ticket_messages.client_id, community_complaint_messages.client_id
--                      the sender's own id for one send, as chat_messages has had since 0150. Unique per
--                      thread and sender, so a POST the browser repeated stores one line even when both
--                      copies arrive together (worker/lib/onceByClientId.ts). NULL for every older line.
--
-- ADDITIVE ONLY: eight nullable columns, two new tables, no row rewritten. Not re-runnable (ALTER; wrangler
-- runs each file once). DEPLOY-AHEAD: on a database without it the chat reads and sends as before and the
-- new doors answer 409 CHAT_FEATURE_UNAVAILABLE. Comments use `--` only.

ALTER TABLE chat_messages ADD COLUMN reply_to_id TEXT;
ALTER TABLE chat_messages ADD COLUMN edited_at TEXT;
ALTER TABLE chat_messages ADD COLUMN deleted_at TEXT;
ALTER TABLE chat_messages ADD COLUMN changed_at TEXT;
ALTER TABLE chat_messages ADD COLUMN media_w INTEGER CHECK (media_w IS NULL OR (media_w BETWEEN 1 AND 20000));
ALTER TABLE chat_messages ADD COLUMN media_h INTEGER CHECK (media_h IS NULL OR (media_h BETWEEN 1 AND 20000));

CREATE INDEX IF NOT EXISTS idx_chat_messages_changed
  ON chat_messages(chat_id, changed_at) WHERE changed_at IS NOT NULL;

-- «Which lines quote this one?» — asked when a line is edited or unsent, and by /sync for each such line:
-- their quotes must change with it. Holds replies only.
CREATE INDEX IF NOT EXISTS idx_chat_messages_reply
  ON chat_messages(chat_id, reply_to_id) WHERE reply_to_id IS NOT NULL;

-- «Was this file unsent?» — asked by /files/chat/... on every picture. Holds unsent attachments only.
CREATE INDEX IF NOT EXISTS idx_chat_messages_unsent_file
  ON chat_messages(file_key) WHERE deleted_at IS NOT NULL AND file_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS chat_reactions (
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK (length(emoji) BETWEEN 1 AND 16),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_reactions_chat ON chat_reactions(chat_id);
-- Deleting an account walks its reactions by this, not by a scan.
CREATE INDEX IF NOT EXISTS idx_chat_reactions_user ON chat_reactions(user_id);

CREATE TABLE IF NOT EXISTS chat_message_edits (
  id INTEGER PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  replaced_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_message_edits_message ON chat_message_edits(message_id);

ALTER TABLE support_ticket_messages ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_support_ticket_messages_client
  ON support_ticket_messages(ticket_id, sender_id, client_id) WHERE client_id IS NOT NULL;

ALTER TABLE community_complaint_messages ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_community_complaint_messages_client
  ON community_complaint_messages(complaint_id, sender_id, client_id) WHERE client_id IS NOT NULL;
