"""Pictures in an EPUB: finding them, sizing them, and reading them back out of the
stored file. Pictures are never copied out of the EPUB; each is a path inside it.
"""
import io
import posixpath
import re
import struct
import zipfile
from dataclasses import dataclass
from typing import Optional
from urllib.parse import unquote

# Smaller than this either way is a spacer, not a picture.
_MIN_SIDE = 4
# A picture among words and no taller than this (CSS px) is part of the line: a glyph,
# a symbol, a formula. Anything bigger stands on its own.
_INLINE_HEIGHT = 48
_LENGTH = re.compile(r"^([\d.]+)(em|rem|%|px|pt)?$")
_SOF = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}


@dataclass(frozen=True)
class Image:
    path: str        # inside the EPUB
    media_type: str
    crc: int
    width: int       # natural size, px
    height: int
    css_width: Optional[str] = None  # the width the book asks for: "30%", "12em", "80px"
    alt: str = ""

    @property
    def fits_in_line(self):
        m = _LENGTH.match(self.css_width or "")
        if not m:
            return self.height <= _INLINE_HEIGHT
        if m.group(2) == "%":
            return False
        width = float(m.group(1)) * (16 if m.group(2) == "em" else 1)
        return width * self.height / self.width <= _INLINE_HEIGHT


def _jpeg_size(data):
    pos = 2
    while pos + 9 <= len(data):
        if data[pos] != 0xFF:
            return None
        marker = data[pos + 1]
        if marker == 0xFF:  # fill byte
            pos += 1
        elif marker in _SOF:
            height, width = struct.unpack(">HH", data[pos + 5:pos + 9])
            return width, height
        elif marker == 0x01 or 0xD0 <= marker <= 0xD8:
            pos += 2
        else:
            pos += 2 + struct.unpack(">H", data[pos + 2:pos + 4])[0]
    return None


def _webp_size(data):
    kind = data[12:16]
    if kind == b"VP8X":
        return (1 + int.from_bytes(data[24:27], "little"),
                1 + int.from_bytes(data[27:30], "little"))
    if kind == b"VP8L":
        bits = int.from_bytes(data[21:25], "little")
        return 1 + (bits & 0x3FFF), 1 + (bits >> 14 & 0x3FFF)
    if kind == b"VP8 ":
        width, height = struct.unpack("<HH", data[26:30])
        return width & 0x3FFF, height & 0x3FFF
    return None


def _svg_size(data):
    m = re.search(r"<svg\b[^>]*>", data.decode("utf-8", "replace"), re.I)
    if not m:
        return None

    def number(name):
        n = re.search(rf"""\s{name}\s*=\s*["']\s*([\d.]+)(?:px|pt)?\s*["']""", m.group(0))
        return float(n.group(1)) if n else None
    width, height = number("width"), number("height")
    if not (width and height):
        box = re.search(r"""viewBox\s*=\s*["']([^"']+)["']""", m.group(0), re.I)
        parts = re.split(r"[\s,]+", box.group(1).strip()) if box else []
        if len(parts) != 4:
            return None
        width, height = float(parts[2]), float(parts[3])
    return round(width), round(height)


def sniff(data):
    """(media type, width, height) from the file's own bytes, or None if it isn't a
    picture browsers can show."""
    try:
        if data[:8] == b"\x89PNG\r\n\x1a\n":
            found = "image/png", struct.unpack(">II", data[16:24])
        elif data[:6] in (b"GIF87a", b"GIF89a"):
            found = "image/gif", struct.unpack("<HH", data[6:10])
        elif data[:2] == b"\xff\xd8":
            found = "image/jpeg", _jpeg_size(data)
        elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            found = "image/webp", _webp_size(data)
        elif b"<svg" in data[:4096]:
            found = "image/svg+xml", _svg_size(data)
        else:
            return None
    except (struct.error, IndexError, ValueError):
        return None
    media_type, size = found
    return (media_type, *size) if size and min(size) > 0 else None


def _length(value):
    """A CSS length or percentage as "<n><unit>", unit being %, em or px; else None."""
    m = _LENGTH.match((value or "").strip().lower())
    try:
        n = float(m.group(1)) if m else 0
    except ValueError:
        n = 0
    if n <= 0:
        return None
    unit = m.group(2) or "px"
    if unit == "pt":
        n, unit = n * 4 / 3, "px"
    return f"{round(n, 3):g}{'em' if unit == 'rem' else unit}"


def _css_width(el, css, width, height):
    """The width the book gives a picture, or None for its natural size."""
    own = css.declared(el)
    asked = _length(own.get("width")) or _length(el.get("width"))
    if not asked:
        tall = _length(own.get("height")) or _length(el.get("height"))
        m = _LENGTH.match(tall or "")
        if not m or m.group(2) == "%":
            return None
        return f"{round(float(m.group(1)) * width / height, 3):g}{m.group(2)}"
    if not asked.endswith("%"):
        return asked
    # A percentage is of the box around it, which may itself be a share of the page.
    share = float(asked[:-1])
    for parent in el.parents:
        if parent.name == "body":
            break
        outer = _length(css.declared(parent).get("width"))
        if outer and outer.endswith("%"):
            share *= float(outer[:-1]) / 100
        elif outer:
            m = _LENGTH.match(outer)
            return f"{round(float(m.group(1)) * share / 100, 3):g}{m.group(2)}"
    return f"{round(min(share, 100), 3):g}%"


class ImageFinder:
    """Resolves the picture elements of an EPUB's documents to Images."""

    def __init__(self, epub_file):
        self._zip = zipfile.ZipFile(epub_file)
        self._root = ""
        try:
            container = self._zip.read("META-INF/container.xml").decode("utf-8", "replace")
            m = re.search(r"""full-path\s*=\s*["']([^"']+)["']""", container)
            self._root = posixpath.dirname(m.group(1)) if m else ""
        except KeyError:
            pass
        self._sniffed = {}

    def close(self):
        self._zip.close()

    def _find(self, doc_name, href):
        base = posixpath.join(self._root, posixpath.dirname(doc_name))
        for name in (href, unquote(href)):
            path = posixpath.normpath(posixpath.join(base, name.split("#")[0]))
            if path not in self._sniffed:
                try:
                    info = self._zip.getinfo(path)
                    found = sniff(self._zip.read(info))
                    self._sniffed[path] = found and (*found, info.CRC)
                except (KeyError, zipfile.BadZipFile, NotImplementedError, RuntimeError):
                    self._sniffed[path] = None
            if self._sniffed[path]:
                return path, self._sniffed[path]
        return None

    def image(self, doc_name, el, css):
        """The Image an <img>, or an <svg> wrapped around one, shows; None if it can't
        be shown (missing file, unsupported format, drawn inline, a spacer)."""
        holder = el if el.name == "img" else el.find("image")
        if holder is None:
            return None
        href = holder.get("src") or holder.get("xlink:href") or holder.get("href")
        hit = self._find(doc_name, href) if href and not href.startswith("data:") else None
        if hit is None:
            return None
        path, (media_type, width, height, crc) = hit
        if min(width, height) < _MIN_SIDE:
            return None
        return Image(path, media_type, crc, width, height,
                     _css_width(el, css, width, height) if el.name == "img" else None,
                     " ".join((el.get("alt") or "").split()))


class _BlobFile(io.RawIOBase):
    """A SQLite blob as a seekable file, so one picture can be read out of a large
    EPUB without loading all of it."""

    def __init__(self, blob):
        self._blob = blob

    def readable(self):
        return True

    def seekable(self):
        return True

    def seek(self, offset, whence=io.SEEK_SET):
        self._blob.seek(offset, whence)
        return self._blob.tell()

    def tell(self):
        return self._blob.tell()

    def readinto(self, buffer):
        data = self._blob.read(len(buffer))
        buffer[:len(data)] = data
        return len(data)


def read_from_source(conn, book_id, path):
    """The bytes of one file inside the book's stored EPUB."""
    with conn.blobopen("book_sources", "data", book_id, readonly=True) as blob:
        with zipfile.ZipFile(io.BufferedReader(_BlobFile(blob), 1 << 16)) as z:
            return z.read(path)
