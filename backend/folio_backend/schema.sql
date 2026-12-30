PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS books (
    id           INTEGER PRIMARY KEY,
    title        TEXT NOT NULL,
    author       TEXT,
    source_hash  TEXT NOT NULL UNIQUE,
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS book_delete_confirmations (
    book_id INTEGER PRIMARY KEY,
    title   TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS books_delete_guard BEFORE DELETE ON books
WHEN NOT EXISTS (
    SELECT 1 FROM book_delete_confirmations
    WHERE book_id = old.id AND title = old.title
) BEGIN
  SELECT RAISE(ABORT, 'book deletion is not confirmed: get the owner''s explicit approval, then use DELETE /books/{id}?confirm_title=<exact title>');
END;
CREATE TRIGGER IF NOT EXISTS books_delete_confirmation_used AFTER DELETE ON books BEGIN
  DELETE FROM book_delete_confirmations WHERE book_id = old.id;
END;

CREATE TABLE IF NOT EXISTS chapters (
    id         INTEGER PRIMARY KEY,
    book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    order_idx  INTEGER NOT NULL,
    parent_id  INTEGER REFERENCES chapters(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS blocks (
    id         INTEGER PRIMARY KEY,
    book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
    order_idx  INTEGER NOT NULL,
    type       TEXT NOT NULL,
    text       TEXT NOT NULL,
    level      INTEGER, -- headings: 1 = most prominent; NULL = unknown
    marks      TEXT     -- JSON [[start, end, kind], ...] over text, in UTF-16 units
);
CREATE INDEX IF NOT EXISTS idx_blocks_book_order ON blocks(book_id, order_idx);
-- Chapter-scoped block lookups (get_blocks by chapter; the toc first_block_id
-- subquery). Without this, first_block_id scans the whole blocks table once per
-- chapter — ~42s for the 1,189-chapter Bible.
CREATE INDEX IF NOT EXISTS idx_blocks_chapter_order ON blocks(chapter_id, order_idx);

-- The uploaded EPUB, kept so formatting can be re-derived later.
CREATE TABLE IF NOT EXISTS book_sources (
    book_id  INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    data     BLOB NOT NULL,
    added_at TEXT NOT NULL,
    version  INTEGER NOT NULL DEFAULT 1 -- ingest.VERSION that last read it
);

-- Pictures, each hung on a block: in the line at character `off` (UTF-16 units), or on
-- its own before (off = 0) or after the block's text. The files stay in the EPUB.
CREATE TABLE IF NOT EXISTS book_images (
    id         INTEGER PRIMARY KEY,
    book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    block_id   INTEGER NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    order_idx  INTEGER NOT NULL,
    off        INTEGER NOT NULL,
    inline     INTEGER NOT NULL,
    path       TEXT NOT NULL, -- inside the EPUB
    media_type TEXT NOT NULL,
    crc        INTEGER NOT NULL,
    width      INTEGER NOT NULL, -- natural size, px
    height     INTEGER NOT NULL,
    css_width  TEXT,             -- the width the book asks for, e.g. 30%
    alt        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_book_images_book ON book_images(book_id, order_idx);
CREATE INDEX IF NOT EXISTS idx_book_images_block ON book_images(block_id);

CREATE VIRTUAL TABLE IF NOT EXISTS blocks_fts USING fts5(
    text, content='blocks', content_rowid='id'
);
CREATE TRIGGER IF NOT EXISTS blocks_ai AFTER INSERT ON blocks BEGIN
  INSERT INTO blocks_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER IF NOT EXISTS blocks_ad AFTER DELETE ON blocks BEGIN
  INSERT INTO blocks_fts(blocks_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER IF NOT EXISTS blocks_au AFTER UPDATE ON blocks BEGIN
  INSERT INTO blocks_fts(blocks_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO blocks_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TABLE IF NOT EXISTS passages (
    id          INTEGER PRIMARY KEY,
    book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    start_block INTEGER NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    start_off   INTEGER NOT NULL,
    end_block   INTEGER NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    end_off     INTEGER NOT NULL,
    created_at  TEXT NOT NULL
);

-- Links name passages and blocks by id, so an id must never be handed out twice: an old
-- link would open something else. SQLite reuses the highest id once its row is deleted;
-- this remembers the highest one ever deleted (see db.next_id).
CREATE TABLE IF NOT EXISTS retired_ids (
    kind   TEXT PRIMARY KEY, -- table name
    max_id INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS passages_retire_id AFTER DELETE ON passages BEGIN
  INSERT INTO retired_ids (kind, max_id) VALUES ('passages', old.id)
  ON CONFLICT (kind) DO UPDATE SET max_id = max(max_id, excluded.max_id);
END;
CREATE TRIGGER IF NOT EXISTS blocks_retire_id AFTER DELETE ON blocks BEGIN
  INSERT INTO retired_ids (kind, max_id) VALUES ('blocks', old.id)
  ON CONFLICT (kind) DO UPDATE SET max_id = max(max_id, excluded.max_id);
END;

CREATE TABLE IF NOT EXISTS highlights (
    id         INTEGER PRIMARY KEY,
    passage_id INTEGER NOT NULL REFERENCES passages(id) ON DELETE CASCADE,
    color      TEXT NOT NULL DEFAULT 'yellow'
);

CREATE TABLE IF NOT EXISTS notes (
    id         INTEGER PRIMARY KEY,
    passage_id INTEGER REFERENCES passages(id) ON DELETE CASCADE,
    chapter_id INTEGER REFERENCES chapters(id) ON DELETE CASCADE,
    book_id    INTEGER REFERENCES books(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((passage_id IS NOT NULL) + (chapter_id IS NOT NULL) + (book_id IS NOT NULL) = 1)
);

CREATE TABLE IF NOT EXISTS tags (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS passage_tags (
    passage_id INTEGER NOT NULL REFERENCES passages(id) ON DELETE CASCADE,
    tag_id     INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (passage_id, tag_id)
);

CREATE TABLE IF NOT EXISTS passage_links (
    id           INTEGER PRIMARY KEY,
    from_passage INTEGER NOT NULL REFERENCES passages(id) ON DELETE CASCADE,
    to_passage   INTEGER NOT NULL REFERENCES passages(id) ON DELETE CASCADE,
    note         TEXT
);

CREATE TABLE IF NOT EXISTS summaries (
    id           INTEGER PRIMARY KEY,
    scope        TEXT NOT NULL,
    scope_id     INTEGER NOT NULL,
    body         TEXT NOT NULL,
    generated_by TEXT NOT NULL DEFAULT 'user',
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reading_position (
    book_id    INTEGER PRIMARY KEY REFERENCES books(id)    ON DELETE CASCADE,
    chapter_id INTEGER              REFERENCES chapters(id) ON DELETE SET NULL,
    block_id   INTEGER              REFERENCES blocks(id)   ON DELETE SET NULL,
    updated_at TEXT NOT NULL
);

-- One row per user page turn. Seconds are the visible time on the preceding
-- page, capped by the client and server so an idle reader cannot earn credit.
CREATE TABLE IF NOT EXISTS reading_activity (
    id          INTEGER PRIMARY KEY,
    book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    seconds     INTEGER NOT NULL CHECK (seconds BETWEEN 15 AND 120),
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reading_activity_time ON reading_activity(created_at);

-- Library shelves: user-named, many-to-many with books (a book may sit on
-- several shelves, like Google Play Books). Purely organizational.
CREATE TABLE IF NOT EXISTS shelves (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS book_shelves (
    book_id  INTEGER NOT NULL REFERENCES books(id)   ON DELETE CASCADE,
    shelf_id INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
    PRIMARY KEY (book_id, shelf_id)
);

-- Whole-database lease: the single writability rule. holder = the machine name
-- allowed to write; NULL = free (read-only everywhere). The row travels with the
-- DB when it is copied between hub and spokes, so enforcement is identical on both.
CREATE TABLE IF NOT EXISTS lease (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  holder      TEXT,
  acquired_at TEXT
);
INSERT OR IGNORE INTO lease (id, holder, acquired_at) VALUES (1, NULL, NULL);
