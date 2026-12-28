"""Give a book already in the library the formatting of its EPUB, in place.

Blocks are never added, removed or re-worded: passages, notes and reading positions
point at block ids and character offsets. Only a block's type, heading level and
marks change, plus chapter titles that were just file names.

Text is compared ignoring whitespace, because earlier versions of the ingester spaced
it differently ("O UR kingdom" for a drop cap), split blocks differently, and stored
a nested paragraph twice.
"""
import hashlib
import re
from bisect import bisect_right
from difflib import SequenceMatcher
from pathlib import Path

from folio_backend import ingest

# Share of a book's characters that must be found in the EPUB to call it the same book.
MIN_MATCH = 0.7
# Shorter text could turn up anywhere, so it only counts as a whole-block match.
_MIN_PARTIAL_CHARS = 20

_FILE_NAME = re.compile(r"\.x?html?$", re.I)
_LABEL = re.compile(r"^(?:chapter|part|section|book)\s+[\w-]+$", re.I)


class NotTheSameBook(ValueError):
    pass


def _squash(text):
    return "".join(text.split())


class _Source:
    """The EPUB's blocks joined into one whitespace-free string."""

    def __init__(self, blocks):
        self.blocks = blocks
        self.keys = [_squash(b.text) for b in blocks]
        self.starts = []
        self.marks = []  # per block: marks in stream positions
        pos = 0
        for b, key in zip(blocks, self.keys):
            self.starts.append(pos)
            at = [0]  # characters before each text index, not counting spaces
            for ch in b.text:
                at.append(at[-1] + (not ch.isspace()))
            self.marks.append([(pos + at[a], pos + at[e], kind) for a, e, kind in b.marks])
            pos += len(key)
        self.stream = "".join(self.keys)

    def marks_within(self, start, text):
        """Marks for `text`, whose non-space characters sit at `start` in the stream."""
        where = [i for i, ch in enumerate(text) if not ch.isspace()]
        end = start + len(where)
        out = []
        i = max(bisect_right(self.starts, start) - 1, 0)
        while i < len(self.blocks) and self.starts[i] < end:
            for a, e, kind in self.marks[i]:
                a, e = max(a, start), min(e, end)
                if a < e:
                    out.append((where[a - start], where[e - start - 1] + 1, kind))
            i += 1
        return sorted(out)


def _align(old_keys, source):
    """For each old block: (stream position, matching source block index or None),
    or None where its text isn't in the EPUB."""
    found = [None] * len(old_keys)
    for op, i1, i2, j1, _ in SequenceMatcher(
            None, old_keys, source.keys, autojunk=False).get_opcodes():
        if op == "equal":
            for k in range(i2 - i1):
                found[i1 + k] = (source.starts[j1 + k], j1 + k)
    index = {}
    for j, key in enumerate(source.keys):
        index.setdefault(key, j)
    cursor = 0
    for i, key in enumerate(old_keys):
        if found[i] is None and key in index:
            found[i] = (source.starts[index[key]], index[key])
        elif found[i] is None and len(key) >= _MIN_PARTIAL_CHARS:
            pos = source.stream.find(key, cursor)
            if pos < 0:
                pos = source.stream.find(key)
            if pos >= 0:
                found[i] = (pos, None)
        if found[i] is not None:
            cursor = found[i][0]
    return found


def refresh(conn, book_id, parsed, data):
    """Apply `parsed`'s formatting to the book and keep `data` as its source.
    Raises NotTheSameBook, changing nothing, if too little of the text matches."""
    source = _Source([b for c in parsed.chapters for b in c.blocks])
    rows = conn.execute(
        "SELECT id, type, text FROM blocks WHERE book_id = ? ORDER BY order_idx",
        (book_id,)).fetchall()
    keys = [_squash(r["text"]) for r in rows]
    found = _align(keys, source)
    total = sum(map(len, keys))
    matched = sum(len(k) for k, f in zip(keys, found) if f is not None)
    if not total or matched / total < MIN_MATCH:
        share = round(100 * matched / total) if total else 0
        raise NotTheSameBook(f"only {share}% of this book's text is in that EPUB")

    for row, hit in zip(rows, found):
        if hit is None:
            continue
        pos, j = hit
        kind, level = row["type"], None
        if j is not None:
            kind, level = source.blocks[j].kind, source.blocks[j].level
        marks = source.marks_within(pos, row["text"])
        conn.execute("UPDATE blocks SET type = ?, level = ?, marks = ? WHERE id = ?",
                     (kind, level, ingest._marks_json(row["text"], marks), row["id"]))
    _name_chapters(conn, book_id)
    ingest.save_source(conn, book_id, data)
    conn.commit()


def _name_chapters(conn, book_id):
    """Title chapters that only have a file name from the heading that opens them."""
    for c in conn.execute("SELECT id, title FROM chapters WHERE book_id = ?",
                          (book_id,)).fetchall():
        if not _FILE_NAME.search(c["title"]):
            continue
        opening = conn.execute(
            "SELECT type, text FROM blocks WHERE chapter_id = ? ORDER BY order_idx LIMIT 2",
            (c["id"],)).fetchall()
        names = []
        for b in opening:
            if b["type"] != "heading":
                break
            names.append(b["text"])
            if not _LABEL.match(b["text"]):
                break
        if names:
            conn.execute("UPDATE chapters SET title = ? WHERE id = ?",
                         (": ".join(names), c["id"]))


def refresh_from_file(conn, book_id, path):
    try:
        parsed = ingest.parse_epub(path)
    except Exception as e:  # ebooklib raises all sorts on a file that isn't an EPUB
        raise NotTheSameBook(f"could not read that file as an EPUB: {e}")
    refresh(conn, book_id, parsed, Path(path).read_bytes())


def add_or_refresh(conn, path):
    """Add an EPUB to the library, or refresh the book it already is there.
    Returns (book id, created)."""
    data = Path(path).read_bytes()
    source_hash = hashlib.sha256(data).hexdigest()
    parsed = ingest.parse_epub(path)
    same_file = conn.execute(
        "SELECT id FROM books WHERE source_hash = ?", (source_hash,)).fetchone()
    if same_file:
        candidates = [same_file["id"]]
    else:  # e.g. the same book downloaded again: same title, and the text agrees
        candidates = [r["id"] for r in conn.execute("SELECT id, title FROM books")
                      if r["title"].casefold().strip() == parsed.title.casefold().strip()]
    for book_id in candidates:
        try:
            refresh(conn, book_id, parsed, data)
            return book_id, False
        except NotTheSameBook:
            if same_file:
                return book_id, False
    return ingest.insert_book(conn, parsed, data, source_hash), True
