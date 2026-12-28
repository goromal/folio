import json
import os
import sqlite3
import tempfile
import unittest

from ebooklib import epub
from fastapi.testclient import TestClient

from folio_backend import db, formatting, ingest
from folio_backend.app import create_app
from folio_backend.epub_style import Style, StyleSheet
from tests.helpers import make_fixture_epub, temp_db

CSS = """
@charset "utf-8";
@media print { .it { font-style: normal } }
p { font-size: 1em } /* body */
.it { font-style: italic }
.big { font-size: 1.6em; font-weight: bold }
.note .ref { vertical-align: super; font-size: 70% }
.sc { font-variant: small-caps }
"""


def make_styled_epub(path, title="Styled Book", extra="", css=CSS):
    book = epub.EpubBook()
    book.set_identifier("folio-styled-" + title)
    book.set_title(title)
    sheet = epub.EpubItem(uid="css", file_name="styles/a.css", media_type="text/css",
                          content=css.encode())
    book.add_item(sheet)
    doc = epub.EpubHtml(title="", file_name="text/index_split_001.html", lang="en",
                        media_type="application/xhtml+xml")
    doc.add_link(href="../styles/a.css", rel="stylesheet", type="text/css")
    doc.content = (
        '<p class="big">CHAPTER VI</p><p class="big">Non-Attachment</p>'
        '<p>He read <em>The Cloud</em> and <span class="it">wept</span>.</p>'
        '<p class="note"><span class="big">O</span>UR kingdom go is a corollary of the '
        '<b>other</b> petition.<span class="ref">12</span></p>'
        "<h2>Section</h2><h4>Sub <i>section</i></h4>"
        '<p>\U0001F600 <span class="sc">Smile</span></p>'
        "<blockquote><p>Quoted words that go on for a while.</p></blockquote>" + extra)
    book.add_item(doc)
    book.spine = [doc]
    book.toc = ()
    book.add_item(epub.EpubNcx())
    epub.write_epub(str(path), book)
    return str(path)


def tmp_epub(**kw):
    return make_styled_epub(os.path.join(tempfile.mkdtemp(), "s.epub"), **kw)


def blocks(conn, book_id):
    return [dict(r, marks=json.loads(r["marks"] or "[]")) for r in conn.execute(
        "SELECT * FROM blocks WHERE book_id = ? ORDER BY order_idx", (book_id,))]


def marked(block):
    """{kind: [text, ...]}, slicing in UTF-16 units as the reader does."""
    raw = block["text"].encode("utf-16-le")
    out = {}
    for a, b, kind in block["marks"]:
        out.setdefault(kind, []).append(raw[2 * a:2 * b].decode("utf-16-le"))
    return out


class ExtractionTest(unittest.TestCase):
    def setUp(self):
        self.conn, _ = temp_db()
        self.path = tmp_epub()
        self.book_id = ingest.ingest_epub(self.conn, self.path)
        self.blocks = blocks(self.conn, self.book_id)

    def by_text(self, start):
        return next(b for b in self.blocks if b["text"].startswith(start))

    def test_italics_and_bold_from_tags_and_stylesheet(self):
        self.assertEqual(marked(self.by_text("He read")), {"i": ["The Cloud", "wept"]})
        kingdom = marked(self.by_text("OUR kingdom"))
        self.assertEqual(kingdom["sup"], ["12"])
        self.assertIn("other", kingdom["b"])

    def test_offsets_are_utf16(self):
        self.assertEqual(marked(self.by_text("\U0001F600")), {"sc": ["Smile"]})

    def test_heading_levels(self):
        levels = [(b["text"], b["level"]) for b in self.blocks if b["type"] == "heading"]
        self.assertEqual(levels, [("CHAPTER VI", 2), ("Non-Attachment", 2),
                                  ("Section", 1), ("Sub section", 2)])

    def test_large_paragraph_is_a_heading_but_a_drop_cap_is_not(self):
        self.assertEqual(self.by_text("CHAPTER VI")["type"], "heading")
        self.assertEqual(self.by_text("CHAPTER VI")["marks"], [])
        self.assertEqual(self.by_text("OUR kingdom")["type"], "para")

    def test_source_is_kept_and_deleted_with_the_book(self):
        with open(self.path, "rb") as fh:
            self.assertEqual(self.conn.execute(
                "SELECT data FROM book_sources").fetchone()["data"], fh.read())
        self.conn.execute("DROP TRIGGER books_delete_guard")
        self.conn.execute("DELETE FROM books")
        self.assertIsNone(self.conn.execute("SELECT 1 FROM book_sources").fetchone())


class StyleSheetTest(unittest.TestCase):
    def test_cascade(self):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup('<div class="a"><p class="x" id="n">t</p></div>', "html.parser")
        css = StyleSheet([".a > .x {font-style: italic} p {font-style: normal; font-size: 24px}"
                          " .x:hover {font-weight: bold} .b .x {font-weight: bold}"])
        self.assertEqual(css.style(soup.p, Style()), Style(italic=True, size=1.5))

    def test_garbage_css_is_survivable(self):
        StyleSheet(["p { font-size: 1.2.3em; } } .x { font-style", "@font-face { src: url(x) }"])


class RefreshTest(unittest.TestCase):
    """A book stored by the first ingester: spaces inside drop caps, a quote's
    paragraph stored twice, file-name chapter titles, and no formatting."""

    OLD = [("para", "CHAPTER VI"), ("para", "Non-Attachment"),
           ("para", "He read The Cloud and wept ."),
           ("para", "O UR kingdom go is a corollary of the other petition. 12"),
           ("heading", "Section"), ("heading", "Sub section"), ("para", "\U0001F600 Smile"),
           ("quote", "Quoted words that go on for a while."),
           ("para", "Quoted words that go on for a while.")]

    def setUp(self):
        self.conn, self.db_path = temp_db()
        c = self.conn
        c.execute("INSERT INTO books VALUES (1, 'Styled Book', NULL, 'old-hash', 't')")
        c.execute("INSERT INTO chapters VALUES (1, 1, 'index_split_001.html', 0, NULL)")
        for i, (kind, text) in enumerate(self.OLD):
            c.execute("INSERT INTO blocks (id, book_id, chapter_id, order_idx, type, text) "
                      "VALUES (?,1,1,?,?,?)", (100 + i, i, kind, text))
        c.execute("INSERT INTO passages VALUES (5, 1, 103, 2, 103, 12, 't')")
        c.execute("INSERT INTO highlights VALUES (6, 5, 'green')")
        c.commit()

    def test_refresh_formats_in_place(self):
        annotations = lambda: [tuple(r) for t in ("passages", "highlights")
                               for r in self.conn.execute(f"SELECT * FROM {t}")]
        before = annotations()
        self.assertEqual(formatting.add_or_refresh(self.conn, tmp_epub()), (1, False))
        after = blocks(self.conn, 1)
        self.assertEqual([(b["id"], b["text"]) for b in after],
                         [(100 + i, t) for i, (_, t) in enumerate(self.OLD)])
        self.assertEqual(annotations(), before)
        self.assertEqual(marked(after[2]), {"i": ["The Cloud", "wept"]})
        self.assertEqual(marked(after[3])["sup"], ["12"])
        self.assertIn("other", marked(after[3])["b"])
        self.assertEqual([b["type"] for b in after[:2]], ["heading", "heading"])
        self.assertEqual((after[4]["level"], after[5]["level"]), (1, 2))
        self.assertEqual(self.conn.execute("SELECT title FROM chapters").fetchone()[0],
                         "CHAPTER VI: Non-Attachment")

    def test_text_split_differently_still_gets_its_marks(self):
        self.conn.execute("UPDATE blocks SET text = ? WHERE id = 102",
                          ("He read The Cloud and wept. OUR kingdom go is a corollary",))
        formatting.add_or_refresh(self.conn, tmp_epub())
        self.assertEqual(marked(blocks(self.conn, 1)[2])["i"], ["The Cloud", "wept"])

    def test_a_different_book_changes_nothing(self):
        other = make_fixture_epub(os.path.join(tempfile.mkdtemp(), "o.epub"))
        before = blocks(self.conn, 1)
        with self.assertRaises(formatting.NotTheSameBook):
            formatting.refresh_from_file(self.conn, 1, other)
        self.assertEqual(blocks(self.conn, 1), before)
        self.assertIsNone(self.conn.execute("SELECT 1 FROM book_sources").fetchone())

    def test_same_title_but_different_text_is_a_new_book(self):
        self.conn.execute("UPDATE blocks SET text = 'Something else entirely ' || id")
        book_id, created = formatting.add_or_refresh(self.conn, tmp_epub())
        self.assertTrue(created)
        self.assertNotEqual(book_id, 1)

    def test_api(self):
        self.conn.close()
        client = TestClient(create_app(self.db_path))
        self.assertFalse(client.get("/books").json()[0]["has_source"])

        def post(url, path):
            with open(path, "rb") as fh:
                return client.post(url, files={"file": ("b.epub", fh)})
        other = make_fixture_epub(os.path.join(tempfile.mkdtemp(), "o.epub"))
        self.assertEqual(post("/books/1/formatting", other).status_code, 422)
        self.assertEqual(post("/books/1/formatting", __file__).status_code, 422)
        self.assertEqual(post("/books/9/formatting", other).status_code, 404)
        r = post("/books/1/formatting", tmp_epub(title="Another Title"))
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["has_source"])
        self.assertEqual(client.get("/books/1/blocks").json()[2]["marks"][0], [8, 17, "i"])
        self.assertFalse(post("/books", tmp_epub()).json()["created"])
        self.assertTrue(post("/books", other).json()["created"])


class UpgradeTest(unittest.TestCase):
    def test_existing_database_gains_the_columns(self):
        path = os.path.join(tempfile.mkdtemp(), "old.db")
        conn = sqlite3.connect(path)
        conn.execute("CREATE TABLE blocks (id INTEGER PRIMARY KEY, book_id INTEGER, "
                     "chapter_id INTEGER, order_idx INTEGER, type TEXT, text TEXT)")
        conn.execute("INSERT INTO blocks VALUES (1, 1, 1, 0, 'para', 'kept')")
        conn.commit()
        conn.close()
        conn = db.connect(path)
        for _ in range(2):  # and running it again is harmless
            db.init_db(conn)
        row = conn.execute("SELECT text, level, marks FROM blocks").fetchone()
        self.assertEqual(tuple(row), ("kept", None, None))


if __name__ == "__main__":
    unittest.main()
