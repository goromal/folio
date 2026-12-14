import os
import tempfile
import unittest
from datetime import date

from folio_backend.db import connect, init_db
from folio_backend.reading_report import reading_credit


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
