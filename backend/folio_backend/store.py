from datetime import datetime, timezone

from folio_backend.api_prefix import API_PREFIX
from folio_backend.db import next_id


def _now():
    return datetime.now(timezone.utc).isoformat()


# ---- passages -------------------------------------------------------------
def create_passage(conn, book_id, start_block, start_off, end_block, end_off):
    cur = conn.execute(
        "INSERT INTO passages "
        "(id, book_id, start_block, start_off, end_block, end_off, created_at) "
        f"VALUES ({next_id('passages')},?,?,?,?,?,?)",
        (book_id, start_block, start_off, end_block, end_off, _now()))
    conn.commit()
    return cur.lastrowid


def get_passage(conn, passage_id):
    return conn.execute(
        "SELECT * FROM passages WHERE id = ?", (passage_id,)).fetchone()


def list_passages(conn, book_id):
    return conn.execute(
        "SELECT * FROM passages WHERE book_id = ? ORDER BY id", (book_id,)).fetchall()


# ---- highlights -----------------------------------------------------------
def add_highlight(conn, passage_id, color="yellow"):
    cur = conn.execute(
        "INSERT INTO highlights (passage_id, color) VALUES (?,?)",
        (passage_id, color))
    conn.commit()
    return cur.lastrowid


# ---- notes ----------------------------------------------------------------
def add_note(conn, body, passage_id=None, chapter_id=None, book_id=None):
    now = _now()
    cur = conn.execute(
        "INSERT INTO notes (passage_id, chapter_id, book_id, body, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?)",
        (passage_id, chapter_id, book_id, body, now, now))
    conn.commit()
    return cur.lastrowid


def update_note(conn, note_id, body):
    conn.execute(
        "UPDATE notes SET body = ?, updated_at = ? WHERE id = ?",
        (body, _now(), note_id))
    conn.commit()


# ---- tags -----------------------------------------------------------------
def add_tag(conn, name):
    conn.execute("INSERT OR IGNORE INTO tags (name) VALUES (?)", (name,))
    conn.commit()
    return conn.execute("SELECT id FROM tags WHERE name = ?", (name,)).fetchone()["id"]


def tag_passage(conn, passage_id, tag_id):
    conn.execute(
        "INSERT OR IGNORE INTO passage_tags (passage_id, tag_id) VALUES (?,?)",
        (passage_id, tag_id))
    conn.commit()


def get_passage_tags(conn, passage_id):
    return conn.execute(
        "SELECT t.id, t.name FROM tags t "
        "JOIN passage_tags pt ON pt.tag_id = t.id "
        "WHERE pt.passage_id = ? ORDER BY t.name", (passage_id,)).fetchall()


# ---- passage links --------------------------------------------------------
def link_passages(conn, from_passage, to_passage, note=None):
    cur = conn.execute(
        "INSERT INTO passage_links (from_passage, to_passage, note) VALUES (?,?,?)",
        (from_passage, to_passage, note))
    conn.commit()
    return cur.lastrowid


def get_links(conn, passage_id):
    # Bidirectional: a link relates two passages, so it surfaces on both ends.
    return conn.execute(
        "SELECT * FROM passage_links WHERE from_passage = ? OR to_passage = ? ORDER BY id",
        (passage_id, passage_id)).fetchall()


# ---- summaries ------------------------------------------------------------
def create_summary(conn, scope, scope_id, body, generated_by="user"):
    cur = conn.execute(
        "INSERT INTO summaries (scope, scope_id, body, generated_by, created_at) "
        "VALUES (?,?,?,?,?)",
        (scope, scope_id, body, generated_by, _now()))
    conn.commit()
    return cur.lastrowid


def get_summaries(conn, scope, scope_id):
    return conn.execute(
        "SELECT * FROM summaries WHERE scope = ? AND scope_id = ? ORDER BY id",
        (scope, scope_id)).fetchall()


def update_summary(conn, summary_id, body, generated_by=None):
    if generated_by is None:
        conn.execute("UPDATE summaries SET body = ? WHERE id = ?", (body, summary_id))
    else:
        conn.execute(
            "UPDATE summaries SET body = ?, generated_by = ? WHERE id = ?",
            (body, generated_by, summary_id))
    conn.commit()


# ---- reading position -----------------------------------------------------
def save_position(conn, book_id, chapter_id, block_id):
    conn.execute(
        "INSERT INTO reading_position (book_id, chapter_id, block_id, updated_at) "
        "VALUES (?,?,?,?) "
        "ON CONFLICT(book_id) DO UPDATE SET "
        "chapter_id = excluded.chapter_id, block_id = excluded.block_id, "
        "updated_at = excluded.updated_at",
        (book_id, chapter_id, block_id, _now()))
    conn.commit()


def get_position(conn, book_id):
    return conn.execute(
        "SELECT * FROM reading_position WHERE book_id = ?", (book_id,)).fetchone()


def get_last_position(conn):
    return conn.execute(
        "SELECT * FROM reading_position ORDER BY updated_at DESC LIMIT 1").fetchone()


def record_reading_activity(conn, book_id, seconds):
    conn.execute(
        "INSERT INTO reading_activity (book_id, seconds, created_at) VALUES (?,?,?)",
        (book_id, seconds, _now()))
    conn.commit()


# ---- library: books + shelves --------------------------------------------
def list_books(conn, book_id=None):
    """Books with their shelf memberships and last-read time (for library sorts)."""
    where, args = ("WHERE b.id = ?", (book_id,)) if book_id is not None else ("", ())
    rows = conn.execute(
        "SELECT b.id, b.title, b.author, b.created_at, rp.updated_at AS last_read_at, "
        "EXISTS (SELECT 1 FROM book_sources s WHERE s.book_id = b.id) AS has_source "
        "FROM books b LEFT JOIN reading_position rp ON rp.book_id = b.id "
        f"{where} ORDER BY b.id", args).fetchall()
    shelves = {}
    for r in conn.execute("SELECT book_id, shelf_id FROM book_shelves ORDER BY shelf_id"):
        shelves.setdefault(r["book_id"], []).append(r["shelf_id"])
    return [dict(r, shelf_ids=shelves.get(r["id"], [])) for r in rows]


def list_shelves(conn):
    return conn.execute(
        "SELECT s.id, s.name, COUNT(bs.book_id) AS book_count FROM shelves s "
        "LEFT JOIN book_shelves bs ON bs.shelf_id = s.id "
        "GROUP BY s.id ORDER BY s.name COLLATE NOCASE").fetchall()


def get_shelf(conn, shelf_id):
    return conn.execute(
        "SELECT s.id, s.name, COUNT(bs.book_id) AS book_count FROM shelves s "
        "LEFT JOIN book_shelves bs ON bs.shelf_id = s.id "
        "WHERE s.id = ? GROUP BY s.id", (shelf_id,)).fetchone()


def create_shelf(conn, name):
    cur = conn.execute(
        "INSERT INTO shelves (name, created_at) VALUES (?, ?)", (name, _now()))
    conn.commit()
    return cur.lastrowid


def rename_shelf(conn, shelf_id, name):
    conn.execute("UPDATE shelves SET name = ? WHERE id = ?", (name, shelf_id))
    conn.commit()


def delete_shelf(conn, shelf_id):
    conn.execute("DELETE FROM shelves WHERE id = ?", (shelf_id,))
    conn.commit()


def set_book_shelves(conn, book_id, shelf_ids):
    """Replace a book's shelf memberships with exactly shelf_ids."""
    conn.execute("DELETE FROM book_shelves WHERE book_id = ?", (book_id,))
    conn.executemany(
        "INSERT INTO book_shelves (book_id, shelf_id) VALUES (?, ?)",
        [(book_id, sid) for sid in dict.fromkeys(shelf_ids)])
    conn.commit()


# ---- deletes --------------------------------------------------------------
def book_deletion_impact(conn, book_id):
    book = conn.execute(
        "SELECT id, title, author FROM books WHERE id = ?", (book_id,)).fetchone()
    if book is None:
        return None

    def count(sql):
        return conn.execute(sql, {"book": book_id}).fetchone()[0]

    in_book = "passage_id IN (SELECT id FROM passages WHERE book_id = :book)"
    return {
        **dict(book),
        "passages": count("SELECT COUNT(*) FROM passages WHERE book_id = :book"),
        "highlights": count(f"SELECT COUNT(*) FROM highlights WHERE {in_book}"),
        "notes": count(
            f"SELECT COUNT(*) FROM notes WHERE book_id = :book OR {in_book} "
            "OR chapter_id IN (SELECT id FROM chapters WHERE book_id = :book)"),
        "tags": count(f"SELECT COUNT(*) FROM passage_tags WHERE {in_book}"),
    }


def delete_book(conn, book_id, confirm_title):
    with conn:
        conn.execute(
            "INSERT OR REPLACE INTO book_delete_confirmations (book_id, title) "
            "VALUES (?, ?)", (book_id, confirm_title))
        conn.execute("DELETE FROM books WHERE id = ?", (book_id,))


def delete_passage(conn, passage_id):
    conn.execute("DELETE FROM passages WHERE id = ?", (passage_id,))
    conn.commit()


def delete_highlight(conn, highlight_id):
    conn.execute("DELETE FROM highlights WHERE id = ?", (highlight_id,))
    conn.commit()


def delete_note(conn, note_id):
    conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
    conn.commit()


def untag_passage(conn, passage_id, tag_id):
    conn.execute("DELETE FROM passage_tags WHERE passage_id = ? AND tag_id = ?",
                 (passage_id, tag_id))
    conn.commit()


def delete_link(conn, link_id):
    conn.execute("DELETE FROM passage_links WHERE id = ?", (link_id,))
    conn.commit()


def delete_summary(conn, summary_id):
    conn.execute("DELETE FROM summaries WHERE id = ?", (summary_id,))
    conn.commit()


def images_by_block(conn, book_id, chapter_id=None):
    """{block id: [picture, ...]} for a book, or one of its chapters."""
    sql = ("SELECT i.* FROM book_images i JOIN blocks b ON b.id = i.block_id "
           "WHERE i.book_id = ?")
    params = [book_id]
    if chapter_id is not None:
        sql += " AND b.chapter_id = ?"
        params.append(chapter_id)
    out = {}
    for r in conn.execute(sql + " ORDER BY i.order_idx", params):
        out.setdefault(r["block_id"], []).append({
            "src": f"{API_PREFIX}/books/{book_id}/images/{r['id']}?v={r['crc']:08x}",
            **{k: r[k] for k in ("width", "height", "css_width", "alt", "off")},
            "inline": bool(r["inline"])})
    return out
