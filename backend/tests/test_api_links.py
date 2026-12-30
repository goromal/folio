import os
import tempfile
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from folio_backend.app import create_app
from folio_backend.db import connect
from tests.helpers import make_fixture_epub


class PassageUrlTest(unittest.TestCase):
    """What links that name a passage or block rely on."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.db = os.path.join(self.dir.name, "folio.db")
        self.epub = make_fixture_epub(os.path.join(self.dir.name, "b.epub"))
        self.client = TestClient(create_app(self.db))
        self.book = self.upload()

    def upload(self):
        with open(self.epub, "rb") as fh:
            return self.client.post("/books", files={"file": ("b.epub", fh)}).json()

    def blocks(self, book):
        return self.client.get(f"/books/{book['id']}/blocks").json()

    def passage(self, book, block):
        return self.client.post("/passages", json={
            "book_id": book["id"], "start_block": block["id"], "start_off": 0,
            "end_block": block["id"], "end_off": 3}).json()

    def test_block_place(self):
        b = self.blocks(self.book)[-1]
        r = self.client.get(f"/blocks/{b['id']}")
        self.assertEqual(r.json(), {"id": b["id"], "book_id": self.book["id"],
                                    "chapter_id": b["chapter_id"]})
        self.assertEqual(self.client.get("/blocks/99999").status_code, 404)

    def test_config_public_url(self):
        with mock.patch.dict(os.environ, {"FOLIO_PUBLIC_URL": "https://hub/folio/"}):
            self.assertEqual(self.client.get("/config").json(),
                             {"public_url": "https://hub/folio/"})
        with mock.patch.dict(os.environ, {"FOLIO_PUBLIC_URL": ""}):
            self.assertEqual(self.client.get("/config").json(), {"public_url": None})

    def test_a_deleted_passage_id_is_not_reused(self):
        block = self.blocks(self.book)[0]
        first, last = self.passage(self.book, block), self.passage(self.book, block)
        self.assertEqual(last["id"], first["id"] + 1)
        self.client.delete(f"/passages/{last['id']}")
        self.client.delete(f"/passages/{first['id']}")  # a lower id must not lower the mark
        self.assertEqual(self.passage(self.book, block)["id"], last["id"] + 1)
        self.assertEqual(self.client.get(f"/passages/{last['id']}").status_code, 404)

    def test_deleting_a_book_retires_its_ids(self):
        old = [b["id"] for b in self.blocks(self.book)]
        old_passage = self.passage(self.book, {"id": old[0]})["id"]
        conn = connect(self.db)
        conn.execute("INSERT INTO book_delete_confirmations VALUES (?, ?)",
                     (self.book["id"], self.book["title"]))
        conn.execute("DELETE FROM books WHERE id = ?", (self.book["id"],))
        conn.commit()
        conn.close()
        again = self.upload()
        new = [b["id"] for b in self.blocks(again)]
        self.assertEqual(new, list(range(max(old) + 1, max(old) + 1 + len(old))))
        self.assertGreater(self.passage(again, {"id": new[0]})["id"], old_passage)


if __name__ == "__main__":
    unittest.main()
