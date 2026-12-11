CREATE TABLE IF NOT EXISTS book_notes (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'topic',
  toc_target TEXT,
  toc_label TEXT,
  title TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_book_notes_book
  ON book_notes(book_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_book_notes_updated
  ON book_notes(updated_at);
