"""Decide whether user page turns earned partial learning credit for a local day."""
import argparse
import sqlite3
from datetime import date, datetime, time, timedelta, timezone


def reading_credit(db_path, day):
    # timestamp() interprets a naive datetime in the host's local timezone,
    # including daylight-saving transitions on either boundary.
    start = datetime.fromtimestamp(datetime.combine(day, time.min).timestamp(), timezone.utc)
    end = datetime.fromtimestamp(
        datetime.combine(day + timedelta(days=1), time.min).timestamp(), timezone.utc)
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        turns, seconds = conn.execute(
            "SELECT COUNT(*), COALESCE(SUM(seconds), 0) FROM reading_activity "
            "WHERE created_at >= ? AND created_at < ?",
            (start.isoformat(), end.isoformat()),
        ).fetchone()
    finally:
        conn.close()
    return "partial" if turns >= 5 and seconds >= 600 else "none"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-path", required=True)
    parser.add_argument("--report-date", type=date.fromisoformat,
                        default=date.today() - timedelta(days=1))
    args = parser.parse_args()
    print(reading_credit(args.db_path, args.report_date))


if __name__ == "__main__":
    main()
