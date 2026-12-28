import os
import struct
import tempfile
import unittest
import zlib

from ebooklib import epub
from fastapi.testclient import TestClient

from folio_backend import epub_images, formatting, ingest
from folio_backend.app import create_app
from tests.helpers import temp_db


def png(width, height):
    def chunk(kind, body):
        return (struct.pack(">I", len(body)) + kind + body
                + struct.pack(">I", zlib.crc32(kind + body)))
    rows = (b"\0" + b"\x80" * width) * height
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


CSS = ".third { width: 30% } .half { width: 50% } .tall { height: 1em }"
PICTURES = {"cover": (600, 800), "map": (1200, 900), "glyph": (40, 20), "dot": (1, 1),
            "plate": (500, 500), "end": (300, 100)}
DOCS = {
    "cover": '<svg width="100%"><image xlink:href="../img/cover.png"/></svg>',
    "one": ('<h1>One</h1><p>Before the map \U0001F600 comes this.</p>'
            '<div class="half"><img class="third" src="../img/map.png" alt="A  map"/></div>'
            '<p>Figure 1. The map.</p>'
            '<p>The sign <img src="../img/glyph.png" class="tall"/> means go<img src="../img/dot.png"/>ld.</p>'
            '<p>* * *</p><p><img src="../img/gone.png"/></p><p>Middle words.</p>'
            '<p>* * *</p><p>A picture <img src="../img/map.png"/> within a paragraph.</p>'),
    "plate": '<div><img src="../img/plate.png"/></div>',
    "two": '<h1>Two</h1><p>Last words of the book.</p><p><img src="../img/end.png"/></p>',
}
# (picture, block text, before/after/inline offset)
EXPECTED = [
    ("cover", "One", 0), ("map", "Figure 1. The map.", 0),
    ("glyph", "The sign means gold.", ("inline", 9)),
    ("map", "A picture within a paragraph.", 29), ("plate", "A picture within a paragraph.", 29),
    ("end", "Last words of the book.", 23)]


def make_epub(title="Pictures"):
    book = epub.EpubBook()
    book.set_identifier("folio-pictures")
    book.set_title(title)
    book.add_item(epub.EpubItem(uid="css", file_name="a.css", media_type="text/css",
                                content=CSS.encode()))
    for name, size in PICTURES.items():
        book.add_item(epub.EpubItem(uid="img-" + name, file_name=f"img/{name}.png",
                                    media_type="image/png", content=png(*size)))
    docs = []
    for name, body in DOCS.items():
        doc = epub.EpubHtml(title="", file_name=f"text/{name}.html", lang="en", uid=name,
                            media_type="application/xhtml+xml")
        doc.add_link(href="../a.css", rel="stylesheet", type="text/css")
        doc.content = body
        book.add_item(doc)
        docs.append(doc)
    book.spine = docs
    book.toc = (epub.Link("text/one.html", "One", "t1"), epub.Link("text/two.html", "Two", "t2"))
    book.add_item(epub.EpubNcx())
    path = os.path.join(tempfile.mkdtemp(), "p.epub")
    epub.write_epub(path, book)
    return path


def placed(conn, book_id=1):
    return [(os.path.basename(r["path"])[:-4], r["text"],
             ("inline", r["off"]) if r["inline"] else r["off"])
            for r in conn.execute(
                "SELECT i.path, i.off, i.inline, b.text FROM book_images i "
                "JOIN blocks b ON b.id = i.block_id WHERE i.book_id = ? ORDER BY i.order_idx",
                (book_id,))]


class ImagesTest(unittest.TestCase):
    def setUp(self):
        self.conn, self.db_path = temp_db()

    def test_pictures_are_placed_and_text_is_unchanged(self):
        ingest.ingest_epub(self.conn, make_epub())
        self.assertEqual(placed(self.conn), EXPECTED)
        sizes = {r["path"][-9:]: r["css_width"] for r in self.conn.execute(
            "SELECT path, css_width FROM book_images ORDER BY order_idx DESC")}
        self.assertEqual(sizes["/glyph.png"[-9:]], "2em")
        self.assertEqual(sizes["g/map.png"], "15%")

    def _old_book(self):
        """The same book as the first ingester stored it: other blocks, no pictures."""
        c = self.conn
        c.execute("INSERT INTO books VALUES (1, 'Pictures', NULL, 'old', 't')")
        c.execute("INSERT INTO chapters VALUES (1, 1, 'One', 0, NULL)")
        for i, text in enumerate([
                "One", "Before the map \U0001F600 comes this. Figure 1. The map.",
                "The sign means go ld.", "* * *", "Middle words.", "* * *",
                "A picture within a paragraph.", "Two", "Last words of the book."]):
            c.execute("INSERT INTO blocks (id, book_id, chapter_id, order_idx, type, text) "
                      "VALUES (?,1,1,?,'para',?)", (100 + i, i, text))
        c.commit()

    def test_refresh_hangs_pictures_on_existing_blocks(self):
        self._old_book()
        blocks = lambda: [tuple(r) for r in self.conn.execute("SELECT id, order_idx, text FROM blocks")]
        before = blocks()
        formatting.add_or_refresh(self.conn, make_epub())
        self.assertEqual(blocks(), before)
        merged = before[1][2]
        want = [("map", merged, len(merged) + 1)  # +1: the emoji is two UTF-16 units
                if text.startswith("Figure") else (name, text.replace("gold", "go ld"), at)
                for name, text, at in EXPECTED]
        self.assertEqual(placed(self.conn), want)
        formatting.add_or_refresh(self.conn, make_epub())  # again: replaced, not doubled
        self.assertEqual(placed(self.conn), want)

    def test_stored_epubs_are_updated_at_start(self):
        ingest.ingest_epub(self.conn, make_epub())
        self.conn.execute("DELETE FROM book_images")
        self.conn.execute("UPDATE book_sources SET version = 1")
        self.conn.commit()
        create_app(self.db_path)
        self.assertEqual(placed(self.conn), EXPECTED)

    def test_an_unreadable_stored_epub_does_not_stop_the_start(self):
        ingest.ingest_epub(self.conn, make_epub())
        self.conn.execute("UPDATE book_sources SET version = 1, data = x'00'")
        self.conn.commit()
        with self.assertLogs("folio_backend.formatting", "ERROR"):
            create_app(self.db_path)
        with self.assertNoLogs("folio_backend.formatting", "ERROR"):
            create_app(self.db_path)
        self.assertEqual(placed(self.conn), EXPECTED)

    def test_api(self):
        ingest.ingest_epub(self.conn, make_epub())
        client = TestClient(create_app(self.db_path))
        chapters = [c["id"] for c in client.get("/books/1/toc").json()]
        first = client.get("/books/1/blocks", params={"chapter_id": chapters[0]}).json()
        cover = first[0]["images"][0]
        self.assertEqual((cover["width"], cover["height"], cover["off"], cover["inline"]),
                         (600, 800, 0, False))
        self.assertEqual(first[2]["images"][0]["alt"], "A map")
        r = client.get(cover["src"])
        self.assertEqual(r.content, png(*PICTURES["cover"]))
        self.assertEqual(r.headers["content-type"], "image/png")
        self.assertIn("immutable", r.headers["cache-control"])
        self.assertIn("sandbox", r.headers["content-security-policy"])
        self.assertEqual(client.get("/books/2/images/1").status_code, 404)
        self.assertEqual(client.get("/books/1/images/99").status_code, 404)

    def test_sniff(self):
        jpeg = (b"\xff\xd8\xff\xe0\x00\x04ab\xff\xc2\x00\x11\x08" + struct.pack(">HH", 50, 70) + b"\0" * 9)
        self.assertEqual(epub_images.sniff(jpeg), ("image/jpeg", 70, 50))
        self.assertEqual(epub_images.sniff(b"GIF89a" + struct.pack("<HH", 7, 5)), ("image/gif", 7, 5))
        self.assertEqual(epub_images.sniff(b'<?xml?><svg viewBox="0 0 30 20.4">'), ("image/svg+xml", 30, 20))
        webp = b"RIFF\0\0\0\0WEBPVP8X" + b"\0" * 8 + b"\x63\0\0\x31\0\0"
        self.assertEqual(epub_images.sniff(webp), ("image/webp", 100, 50))
        for bad in (b"", b"\xff\xd8", b"\x89PNG\r\n\x1a\n", b"<svg>", b"plain text"):
            self.assertIsNone(epub_images.sniff(bad))


if __name__ == "__main__":
    unittest.main()
