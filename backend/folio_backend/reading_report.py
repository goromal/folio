"""Decide what survey credit a local day of folio use earned.

By default, page turns earn partial learning credit. With --shelf, any activity
in a book on that shelf earns full credit.
"""
import argparse
import sqlite3
from datetime import date, datetime, time, timedelta, timezone


def _day_bounds(day):
    # timestamp() interprets a naive datetime in the host's local timezone,
    # including daylight-saving transitions on either boundary.
    start = datetime.fromtimestamp(datetime.combine(day, time.min).timestamp(), timezone.utc)
    end = datetime.fromtimestamp(
        datetime.combine(day + timedelta(days=1), time.min).timestamp(), timezone.utc)
    return start.isoformat(), end.isoformat()


def reading_credit(db_path, day):
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        turns, seconds = conn.execute(
            "SELECT COUNT(*), COALESCE(SUM(seconds), 0) FROM reading_activity "
            "WHERE created_at >= ? AND created_at < ?",
            _day_bounds(day),
        ).fetchone()
    finally:
        conn.close()
    return "partial" if turns >= 5 and seconds >= 600 else "none"


def shelf_credit(db_path, day, shelf):
    """"full" if a book on the shelf was read, highlighted, or annotated that day.

    reading_position catches page turns too quick for reading_activity, but holds
    only each book's latest move, so it cannot vouch for a day read past since.
    """
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        row = conn.execute("SELECT id FROM shelves WHERE name = ?", (shelf,)).fetchone()
        if row is None:
            raise LookupError(f"no shelf named {shelf!r}")
        start, end = _day_bounds(day)
        active = conn.execute(
            """
            WITH activity(book_id, at) AS (
                SELECT book_id, created_at FROM reading_activity
                UNION ALL SELECT book_id, updated_at FROM reading_position
                UNION ALL SELECT book_id, created_at FROM passages
                UNION ALL
                SELECT COALESCE(n.book_id, p.book_id, c.book_id), n.created_at
                FROM notes n
                LEFT JOIN passages p ON p.id = n.passage_id
                LEFT JOIN chapters c ON c.id = n.chapter_id
            )
            SELECT EXISTS (
                SELECT 1 FROM activity JOIN book_shelves USING (book_id)
                WHERE shelf_id = ? AND at >= ? AND at < ?
            )
            """,
            (row[0], start, end),
        ).fetchone()[0]
    finally:
        conn.close()
    return "full" if active else "none"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-path", required=True)
    parser.add_argument("--report-date", type=date.fromisoformat,
                        default=date.today() - timedelta(days=1))
    parser.add_argument("--shelf", help="report full credit for any activity on this shelf")
    args = parser.parse_args()
    if args.shelf is None:
        print(reading_credit(args.db_path, args.report_date))
        return
    try:
        print(shelf_credit(args.db_path, args.report_date, args.shelf))
    except LookupError as err:
        parser.exit(1, f"{err}\n")


if __name__ == "__main__":
    main()
