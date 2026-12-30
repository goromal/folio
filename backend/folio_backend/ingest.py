import hashlib
import json
import posixpath
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
from urllib.parse import unquote

import ebooklib
from ebooklib import epub
from bs4 import BeautifulSoup
from bs4.element import NavigableString, PreformattedString

from folio_backend.db import next_id
from folio_backend.epub_images import Image, ImageFinder
from folio_backend.epub_style import Style, StyleSheet

# What this ingester takes from an EPUB. Raise it when that grows, and books whose EPUB
# is stored are brought up to date at the next start (formatting.update_stored).
VERSION = 2  # 1: headings and marks; 2: pictures

# Leaf blocks: their whole text becomes one block. A <p> takes the type of
# its context (para, or list/quote when inside <li>/<blockquote>).
LEAF_TAGS = {"p": None, "h1": "heading", "h2": "heading", "h3": "heading",
             "h4": "heading", "h5": "heading", "h6": "heading"}
# Containers that set the block type for the text inside them.
CONTEXT_TAGS = {"li": "list", "blockquote": "quote"}
INLINE_TAGS = {
    "a", "abbr", "b", "bdi", "bdo", "big", "br", "cite", "code", "dfn", "em",
    "font", "i", "kbd", "mark", "q", "rp", "rt", "ruby", "s", "samp",
    "small", "span", "strike", "strong", "sub", "sup", "time", "tt", "u",
    "var", "wbr",
}
IMAGE_TAGS = {"img", "svg"}
SKIP_TAGS = {"head", "script", "style", "title", "math", "template"}
# Converted (e.g. Kindle->EPUB) books mark headings as <div class="heading_x">.
_HEADING_CLASS = re.compile(r"heading|^(?:chapter[-_]?)?title$|^h[1-6]$", re.I)


def _now():
    return datetime.now(timezone.utc).isoformat()


def _meta(book, field, default=None):
    vals = book.get_metadata("DC", field)
    return vals[0][0] if vals else default


def _norm(text):
    return re.sub(r"\s+", " ", text).strip()


@dataclass
class Block:
    """One extracted block. `marks` are (start, end, kind) character ranges over
    `text`, kind being i, b, sc (small caps), sup or sub."""
    kind: str
    text: str
    marks: list = field(default_factory=list)
    level: Optional[int] = None  # headings: 1 = most prominent
    size: float = 1.0            # smallest text size in the block
    images: list = field(default_factory=list)  # [Placed], in reading order


@dataclass
class Placed:
    """A picture's place in a block: in the line at character `off`, or on its own
    before (off = 0) or after (off = length) the text. Pictures add no text, so nothing
    that counts characters has to know about them."""
    image: Image
    off: int
    inline: bool = False


@dataclass
class ParsedChapter:
    title: str
    blocks: list


@dataclass
class ParsedBook:
    title: str
    author: Optional[str]
    chapters: list


def _runs(el, style, css, find):
    """[(raw text or Image, Style)] of `el`. Inline tags join without a separator (so a drop
    cap <span>T</span>he reads "The"); <br> and block boundaries become spaces."""
    out = []
    for c in el.children:
        if isinstance(c, NavigableString):
            if not isinstance(c, PreformattedString):  # comments, PIs, doctype
                out.append((str(c), style))
        elif c.name in IMAGE_TAGS:
            if image := find(c):
                out.append((image, style))
        elif c.name in SKIP_TAGS:
            continue
        elif c.name == "br":
            out.append((" ", style))
        elif c.name in INLINE_TAGS:
            out.extend(_runs(c, css.style(c, style), css, find))
        else:
            out.append((" ", style))
            out.extend(_runs(c, css.style(c, style), css, find))
            out.append((" ", style))
    return out


def _styled_text(runs):
    """Whitespace-normalized text (as _norm would give), each character's Style, and
    [(Image, character index)]."""
    chars, styles, images = [], [], []
    for text, style in runs:
        if isinstance(text, Image):
            images.append((text, len(chars)))
            continue
        for ch in text:
            if ch.isspace():
                if not chars or chars[-1] == " ":
                    continue
                ch = " "
            chars.append(ch)
            styles.append(style)
    if chars and chars[-1] == " ":
        chars.pop()
        styles.pop()
    return "".join(chars), styles, images


_MARKS = (("i", lambda s: s.italic), ("b", lambda s: s.bold), ("sc", lambda s: s.caps),
          ("sup", lambda s: s.shift == "sup"), ("sub", lambda s: s.shift == "sub"))


def _marks(text, styles):
    out = []
    for kind, has in _MARKS:
        start = None
        for i in range(len(text) + 1):
            on = i < len(text) and has(styles[i])
            if on and start is None:
                start = i
            elif not on and start is not None:
                a, b = start, i
                while a < b and text[a] == " ":
                    a += 1
                while b > a and text[b - 1] == " ":
                    b -= 1
                if a < b:
                    out.append((a, b, kind))
                start = None
    return sorted(out)


def _context_kind(el, kind):
    if el.name in CONTEXT_TAGS:
        return CONTEXT_TAGS[el.name]
    if any(_HEADING_CLASS.search(c) for c in el.get("class") or []):
        return "heading"
    return kind


def _extract_blocks(root, css, find):
    """Ordered Blocks for a document, and any pictures left over after the last (all of
    them, when there is no text). `find` turns a picture element into an Image or None. Walks the tree rather than matching a tag
    allowlist, so text in generic containers (<div>, <td>, ...) is kept; each run
    of inline content between block boundaries is a block."""
    blocks = []
    waiting = []  # pictures since the last text: they go before the next

    def emit(kind, runs, level=None):
        text, styles, images = _styled_text(runs)
        if not text:
            waiting.extend(image for image, _ in images)
            return
        placed = [Placed(image, 0) for image in waiting]
        waiting.clear()
        for image, at in images:
            if image.fits_in_line:
                placed.append(Placed(image, min(at, len(text)), inline=True))
            else:
                placed.append(Placed(image, len(text) if at else 0))
        size = min(s.size for ch, s in zip(text, styles) if ch != " ")
        blocks.append(Block(kind, text, _marks(text, styles), level, size, placed))

    def walk(el, kind, style):
        run = []
        for c in el.children:
            if isinstance(c, NavigableString):
                if not isinstance(c, PreformattedString):
                    run.append((str(c), style))
            elif c.name in IMAGE_TAGS:
                if image := find(c):
                    run.append((image, style))
            elif c.name in SKIP_TAGS:
                continue
            elif c.name == "br":
                run.append((" ", style))
            elif c.name in INLINE_TAGS:
                run.extend(_runs(c, css.style(c, style), css, find))
            else:
                emit(kind, run)
                run = []
                inner = css.style(c, style)
                if c.name in LEAF_TAGS:
                    tag_kind = LEAF_TAGS[c.name]
                    emit(tag_kind or kind, _runs(c, inner, css, find),
                         int(c.name[1]) if tag_kind else None)
                else:
                    walk(c, _context_kind(c, kind), inner)
        emit(kind, run)

    walk(root, "para", css.style(root, Style()))
    return blocks, waiting


# A paragraph set this much larger than the body text is a heading in disguise,
# unless it is too long to be one (a pull quote, a large-print note).
_HEADING_RATIO = 1.2
_HEADING_MAX_CHARS = 150


def _assign_headings(blocks):
    """Settle heading types and levels across the whole book (in place).

    <h1>..<h6> are ranked densely, so a book that starts at h2 still gets a level 1.
    Everything else goes by size relative to the book's most common text size."""
    sizes = Counter()
    for b in blocks:
        if b.kind != "heading":
            sizes[round(b.size, 2)] += len(b.text)
    base = sizes.most_common(1)[0][0] if sizes else 1.0
    rank = {n: i + 1 for i, n in enumerate(sorted({b.level for b in blocks if b.level}))}
    for b in blocks:
        ratio = b.size / base
        if (b.kind == "para" and ratio >= _HEADING_RATIO
                and len(b.text) <= _HEADING_MAX_CHARS and any(c.isalnum() for c in b.text)):
            b.kind = "heading"
        if b.kind != "heading":
            continue
        b.level = rank[b.level] if b.level else (
            1 if ratio >= 1.8 else 2 if ratio >= 1.4 else 3 if ratio >= 1.15 else 4)
        # Headings are bold anyway; a mark saying so for the whole of one is noise.
        b.marks = [m for m in b.marks if m != (0, len(b.text), "b")]


def _toc_titles(book):
    """Map spine file name -> title of the first TOC entry pointing into it."""
    titles = {}

    def visit(entries):
        for entry in entries:
            if isinstance(entry, (tuple, list)):
                visit(entry)
                continue
            href = (getattr(entry, "href", "") or "").split("#")[0]
            title = _norm(getattr(entry, "title", "") or "")
            if href and title:
                titles.setdefault(posixpath.normpath(href), title)

    # ebooklib gives a bare Link, not a list, when the TOC has a single entry.
    visit(book.toc if isinstance(book.toc, (tuple, list)) else [book.toc])
    return titles


def _lookup_title(titles, name):
    name = posixpath.normpath(name)
    if name in titles:
        return titles[name]
    # TOC hrefs are relative to the NCX/nav doc, which may sit in a different
    # directory than the OPF that item names are relative to.
    matches = [t for href, t in titles.items()
               if posixpath.basename(href) == posixpath.basename(name)]
    return matches[0] if len(matches) == 1 else None


def _stylesheet(book, item, cache):
    """The StyleSheet for a document: its linked and embedded CSS."""
    raw = item.content or b""
    raw = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else raw
    head = raw[:raw.lower().find("<body")] if "<body" in raw.lower() else raw
    hrefs = []
    for tag in re.findall(r"<link\b[^>]*>", head, re.I):
        m = re.search(r"""href\s*=\s*["']([^"']+\.css)["']""", tag, re.I)
        if m:
            hrefs.append(posixpath.normpath(posixpath.join(
                posixpath.dirname(item.get_name()), unquote(m.group(1)))))
    embedded = re.findall(r"<style\b[^>]*>(.*?)</style>", head, re.I | re.S)
    key = (tuple(hrefs), tuple(embedded))
    if key not in cache:
        sheets = [book.get_item_with_href(h) for h in hrefs]
        cache[key] = StyleSheet(
            [i.get_content().decode("utf-8", "replace") for i in sheets if i] + embedded)
    return cache[key]


def parse_epub(path):
    """Read an EPUB into a ParsedBook, without touching the database."""
    book = epub.read_epub(path)
    toc = _toc_titles(book)
    css_cache = {}
    finder = ImageFinder(path)
    docs = []
    for idref, linear in book.spine:
        item = book.get_item_with_id(idref)
        if item is None or item.get_type() != ebooklib.ITEM_DOCUMENT:
            continue
        if linear == "no":
            continue
        if isinstance(item, epub.EpubNav):
            continue
        if "nav" in (getattr(item, "properties", None) or []):
            continue
        soup = BeautifulSoup(item.get_content(), "html.parser")
        name, css = item.get_name(), _stylesheet(book, item, css_cache)
        docs.append((name, *_extract_blocks(
            soup.body or soup, css, lambda el: finder.image(name, el, css))))
    finder.close()
    _assign_headings([b for _, blocks, _ in docs for b in blocks])

    chapters = []
    current = None  # opened lazily, so docs with no text add no chapter
    chap_title = None
    chap_from_toc = False
    carried = []  # pictures from documents without text (cover, plates)
    for name, blocks, images in docs:
        title = _lookup_title(toc, name)
        # A doc the TOC doesn't list (e.g. a split-off part, per-chapter
        # endnotes) continues the TOC chapter before it.
        if title is not None or not chap_from_toc:
            chap_title = title or next(
                (b.text for b in blocks if b.kind == "heading"), name)
            chap_from_toc = title is not None
            current = None
        if blocks and current is None:
            current = ParsedChapter(chap_title, [])
            chapters.append(current)
        if blocks:
            blocks[0].images[:0] = [Placed(image, 0) for image in carried]
            carried = []
            current.blocks.extend(blocks)
        if current is not None:
            last = current.blocks[-1]
            last.images.extend(Placed(image, len(last.text)) for image in images)
        else:
            carried.extend(images)
    if carried and chapters:
        last = chapters[-1].blocks[-1]
        last.images.extend(Placed(image, len(last.text)) for image in carried)
    return ParsedBook(_meta(book, "title") or Path(str(path)).stem, _meta(book, "creator"), chapters)


def _utf16(text, off):
    """A character offset in UTF-16 units, the unit every passage anchor uses (they come
    from the browser). Differs from Python's only past U+FFFF."""
    return off + sum(ord(c) > 0xFFFF for c in text[:off])


def _marks_json(text, marks):
    """Marks as stored."""
    if not marks:
        return None
    if not text.isascii():
        marks = [(_utf16(text, a), _utf16(text, b), kind) for a, b, kind in marks]
    return json.dumps(marks, separators=(",", ":"))


def save_images(conn, book_id, placed):
    """Replace the book's pictures. `placed` is [(block id, block text, Placed)]."""
    conn.execute("DELETE FROM book_images WHERE book_id = ?", (book_id,))
    conn.executemany(
        "INSERT INTO book_images (book_id, block_id, order_idx, off, inline, path, "
        "media_type, crc, width, height, css_width, alt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        [(book_id, block_id, i, _utf16(text, p.off), p.inline, p.image.path,
          p.image.media_type, p.image.crc, p.image.width, p.image.height,
          p.image.css_width, p.image.alt)
         for i, (block_id, text, p) in enumerate(placed)])


def save_source(conn, book_id, data):
    """Keep the EPUB itself (inside the DB, so it is backed up, travels between
    machines and is deleted with the book)."""
    conn.execute("INSERT OR REPLACE INTO book_sources (book_id, data, added_at, version) "
                 "VALUES (?,?,?,?)", (book_id, data, _now(), VERSION))


def ingest_epub(conn, path):
    """Parse an EPUB into books/chapters/blocks. Idempotent by content hash."""
    data = Path(path).read_bytes()
    source_hash = hashlib.sha256(data).hexdigest()

    existing = conn.execute(
        "SELECT id FROM books WHERE source_hash = ?", (source_hash,)).fetchone()
    if existing:
        return existing["id"]
    return insert_book(conn, parse_epub(path), data, source_hash)


def insert_book(conn, parsed, data, source_hash):
    cur = conn.execute(
        "INSERT INTO books (title, author, source_hash, created_at) VALUES (?,?,?,?)",
        (parsed.title, parsed.author, source_hash, _now()))
    book_id = cur.lastrowid
    order = 0
    placed = []
    for chap_order, chapter in enumerate(parsed.chapters):
        chapter_id = conn.execute(
            "INSERT INTO chapters (book_id, title, order_idx, parent_id) "
            "VALUES (?,?,?,NULL)", (book_id, chapter.title, chap_order)).lastrowid
        for b in chapter.blocks:
            block_id = conn.execute(
                "INSERT INTO blocks (id, book_id, chapter_id, order_idx, type, text, level, marks) "
                f"VALUES ({next_id('blocks')},?,?,?,?,?,?,?)",
                (book_id, chapter_id, order, b.kind, b.text, b.level,
                 _marks_json(b.text, b.marks))).lastrowid
            placed += [(block_id, b.text, p) for p in b.images]
            order += 1
    save_images(conn, book_id, placed)
    save_source(conn, book_id, data)
    conn.commit()
    return book_id


def ingest_scriptures(conn, volume):
    """Insert one normalized scripture volume as a folio book.

    `volume` = {title, label, chapters:[{title, verses:[{num, text}]}]}.
    One block per verse (type "para"), verse number prefixed into the text.
    Idempotent by content hash, mirroring ingest_epub."""
    canonical = json.dumps(volume, sort_keys=True, ensure_ascii=False).encode("utf-8")
    source_hash = hashlib.sha256(canonical).hexdigest()

    existing = conn.execute(
        "SELECT id FROM books WHERE source_hash = ?", (source_hash,)).fetchone()
    if existing:
        return existing["id"]

    cur = conn.execute(
        "INSERT INTO books (title, author, source_hash, created_at) VALUES (?,?,?,?)",
        (volume["title"], volume.get("label"), source_hash, _now()))
    book_id = cur.lastrowid

    order = 0
    for chap_order, chapter in enumerate(volume["chapters"]):
        ccur = conn.execute(
            "INSERT INTO chapters (book_id, title, order_idx, parent_id) "
            "VALUES (?,?,?,NULL)", (book_id, chapter["title"], chap_order))
        chapter_id = ccur.lastrowid
        for verse in chapter["verses"]:
            conn.execute(
                "INSERT INTO blocks (id, book_id, chapter_id, order_idx, type, text) "
                f"VALUES ({next_id('blocks')},?,?,?,?,?)",
                (book_id, chapter_id, order, "para",
                 f'{verse["num"]} {verse["text"]}'))
            order += 1

    conn.commit()
    return book_id
