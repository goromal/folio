import os
import tempfile
import unittest
from datetime import date

from folio_backend.db import connect, init_db
from folio_backend.reading_report import reading_credit, shelf_credit


class ReadingReportTest(unittest.TestCase):
    def test_requires_five_turns_and_ten_minutes_on_local_day(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "folio.db")
            conn = connect(path)
            init_db(conn)
            book = conn.execute(
                "INSERT INTO books(title,source_hash,created_at) VALUES (?,?,?)",
                ("Book", "hash", "2026-12-10T00:00:00+00:00"),
            ).lastrowid
            stamp = "2026-12-13T20:00:00+00:00"
            for _ in range(4):
                conn.execute("INSERT INTO reading_activity(book_id,seconds,created_at) VALUES (?,?,?)",
                             (book, 120, stamp))
            conn.commit()
            self.assertEqual(reading_credit(path, date(2026, 12, 13)), "none")
            for _ in range(2):
                conn.execute("INSERT INTO reading_activity(book_id,seconds,created_at) VALUES (?,?,?)",
                             (book, 60, stamp))
            conn.commit()
            self.assertEqual(reading_credit(path, date(2026, 12, 13)), "partial")
            self.assertEqual(reading_credit(path, date(2026, 12, 12)), "none")
            conn.close()


class ShelfReportTest(unittest.TestCase):
    DAY = date(2026, 12, 13)
    STAMP = "2026-12-13T20:00:00+00:00"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = os.path.join(tmp.name, "folio.db")
        self.conn = connect(self.path)
        self.addCleanup(self.conn.close)
        init_db(self.conn)
        shelf = self._insert("shelves", name="LDS", created_at=self.STAMP)
        self.on_shelf, self.off_shelf = (
            self._insert("books", title=t, source_hash=t, created_at=self.STAMP)
            for t in ("on", "off"))
        self._insert("book_shelves", book_id=self.on_shelf, shelf_id=shelf)

    def _insert(self, table, **values):
        rowid = self.conn.execute(
            f"INSERT INTO {table}({','.join(values)}) VALUES ({','.join('?' * len(values))})",
            tuple(values.values())).lastrowid
        self.conn.commit()
        return rowid

    def _passage(self, book, stamp):
        block = self._insert("blocks", book_id=book, order_idx=0, type="para", text="text")
        return self._insert("passages", book_id=book, start_block=block, start_off=0,
                            end_block=block, end_off=4, created_at=stamp)

    def assertCredit(self, expected, day=DAY):
        self.assertEqual(shelf_credit(self.path, day, "LDS"), expected)

    def test_shelving_a_book_is_not_activity(self):
        self.assertCredit("none")

    def test_activity_off_the_shelf_does_not_count(self):
        self._insert("reading_activity", book_id=self.off_shelf, seconds=60, created_at=self.STAMP)
        self._insert("reading_position", book_id=self.off_shelf, updated_at=self.STAMP)
        self._passage(self.off_shelf, self.STAMP)
        self.assertCredit("none")

    def test_single_page_turn_counts_only_on_its_day(self):
        self._insert("reading_activity", book_id=self.on_shelf, seconds=15, created_at=self.STAMP)
        self.assertCredit("full")
        self.assertCredit("none", date(2026, 12, 12))
        self.assertCredit("none", date(2026, 12, 14))

    def test_position_change_counts(self):
        self._insert("reading_position", book_id=self.on_shelf, updated_at=self.STAMP)
        self.assertCredit("full")

    def test_passage_counts(self):
        self._passage(self.on_shelf, self.STAMP)
        self.assertCredit("full")

    def test_passage_chapter_and_book_notes_count(self):
        passage = self._passage(self.on_shelf, "2026-12-01T20:00:00+00:00")
        chapter = self._insert("chapters", book_id=self.on_shelf, title="c", order_idx=0)
        for day, target in ((3, {"passage_id": passage}), (5, {"chapter_id": chapter}),
                            (7, {"book_id": self.on_shelf})):
            stamp = f"2026-12-{day:02d}T20:00:00+00:00"
            self.assertCredit("none", date(2026, 12, day))
            self._insert("notes", body="n", created_at=stamp, updated_at=stamp, **target)
            self.assertCredit("full", date(2026, 12, day))

    def test_unknown_shelf_is_an_error(self):
        with self.assertRaises(LookupError):
            shelf_credit(self.path, self.DAY, "Missing")
