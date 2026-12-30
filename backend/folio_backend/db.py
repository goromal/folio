import sqlite3
from pathlib import Path

SCHEMA_PATH = Path(__file__).parent / "schema.sql"


def connect(db_path):
    # check_same_thread=False: FastAPI runs sync endpoint dependencies in a
    # threadpool and may run the db() generator's teardown (conn.close()) on a
    # different thread than its setup. Each request still uses its own connection
    # (no concurrent sharing), so relaxing the thread check is safe and avoids a
    # sqlite3.ProgrammingError -> HTTP 500 under a real uvicorn server.
    conn = sqlite3.connect(db_path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    # Wait (up to 5s) for a competing writer instead of failing immediately with
    # "database is locked": each request uses its own connection, so a slow read
    # overlapping a position/annotation write would otherwise 500 under load.
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


# Columns added to tables that existing databases already have (CREATE TABLE IF NOT
# EXISTS leaves those alone).
_ADDED_COLUMNS = (("blocks", "level", "INTEGER"), ("blocks", "marks", "TEXT"),
                  ("book_sources", "version", "INTEGER NOT NULL DEFAULT 1"))


def next_id(table):
    """SQL for an id `table` has never used, for the tables whose ids appear in links."""
    return (f"(SELECT 1 + max(ifnull((SELECT max(id) FROM {table}), 0), "
            f"ifnull((SELECT max_id FROM retired_ids WHERE kind = '{table}'), 0)))")


def init_db(conn):
    """Create or upgrade the schema. Safe to run on any folio database."""
    conn.executescript(SCHEMA_PATH.read_text())
    for table, column, decl in _ADDED_COLUMNS:
        if column not in {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.commit()
