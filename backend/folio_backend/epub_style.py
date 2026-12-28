"""Just enough CSS to tell which text in an EPUB is italic, bold, raised, small
caps, or large, and how wide pictures are. Many books carry this only in stylesheets (<span class="c3">).

Covers tag/class/id selectors with descendant or child combinators. Rules using
anything else (pseudo-classes, attributes, siblings) and @media blocks are ignored.
"""
import re
from typing import NamedTuple, Optional

_HEADING_SIZES = {"h1": 2.0, "h2": 1.5, "h3": 1.17, "h4": 1.0, "h5": 0.83, "h6": 0.67}
_ITALIC_TAGS = {"i", "em", "cite", "dfn", "var"}
_BOLD_TAGS = {"b", "strong"}
_KEYWORD_SIZES = {"xx-small": 0.6, "x-small": 0.75, "small": 0.89, "medium": 1.0,
                  "large": 1.2, "x-large": 1.5, "xx-large": 2.0}
_PROPS = {"font", "font-style", "font-weight", "font-size", "font-variant",
          "font-variant-caps", "vertical-align", "width", "height"}
_COMPOUND = re.compile(r"^([a-zA-Z][\w-]*|\*)?((?:[.#][\w-]+)*)$")
_SIZE = re.compile(r"^([\d.]+)(em|rem|%|px|pt)$")


class Style(NamedTuple):
    """Computed text style. `size` is relative to the reader's normal text."""
    italic: bool = False
    bold: bool = False
    caps: bool = False
    shift: Optional[str] = None  # "sup" | "sub"
    size: float = 1.0


def _declarations(body):
    out = {}
    for decl in body.split(";"):
        name, _, value = decl.partition(":")
        name = name.strip().lower()
        if name in _PROPS:
            out[name] = value.replace("!important", "").strip().lower()
    return out


def _selector(text):
    """[(tag, classes, id), ...] outermost first, or None if unsupported."""
    parts = []
    for token in text.replace(">", " ").split():
        m = _COMPOUND.match(token)
        if not m:
            return None
        names = re.findall(r"([.#])([\w-]+)", m.group(2))
        tag = (m.group(1) or "*").lower()
        parts.append((None if tag == "*" else tag,
                      frozenset(n for k, n in names if k == "."),
                      next((n for k, n in names if k == "#"), None)))
    return parts or None


def _rules(css):
    """Yield (selector text, declarations) for each top-level rule."""
    css = re.sub(r"/\*.*?\*/|<!--|-->", "", css, flags=re.S)
    css = re.sub(r"@(?:import|charset|namespace)[^;{}]*;", "", css)
    pos = 0
    while (start := css.find("{", pos)) >= 0:
        prelude = css[pos:start].strip()
        depth, end = 1, start + 1
        while end < len(css) and depth:
            depth += {"{": 1, "}": -1}.get(css[end], 0)
            end += 1
        if not prelude.startswith("@"):
            decls = _declarations(css[start + 1:end - 1])
            if decls:
                yield prelude, decls
        pos = end


def _matches(el, part):
    tag, classes, id_ = part
    return ((tag is None or el.name == tag)
            and classes <= set(el.get("class") or ())
            and (id_ is None or el.get("id") == id_))


def _size(value, parent):
    if value in _KEYWORD_SIZES:
        return _KEYWORD_SIZES[value]
    if value in ("smaller", "larger"):
        return parent * (1.2 if value == "larger" else 1 / 1.2)
    m = _SIZE.match(value)
    try:
        n = float(m.group(1)) if m else 0
    except ValueError:
        n = 0
    if n <= 0:
        return parent
    return {"em": n * parent, "%": n / 100 * parent, "rem": n,
            "px": n / 16, "pt": n / 12}[m.group(2)]


class StyleSheet:
    """The cascade for one document: its stylesheets' text, in order."""

    def __init__(self, sheets):
        self._by_key = {}
        order = 0
        for css in sheets:
            for prelude, decls in _rules(css):
                for text in prelude.split(","):
                    parts = _selector(text)
                    if parts is None:
                        continue
                    spec = (sum(p[2] is not None for p in parts),
                            sum(len(p[1]) for p in parts),
                            sum(p[0] is not None for p in parts))
                    tag, classes, id_ = parts[-1]
                    key = min(classes, default=None)
                    key = f".{key}" if key else f"#{id_}" if id_ else tag
                    self._by_key.setdefault(key, []).append((spec, order, parts, decls))
                    order += 1

    def declared(self, el):
        """{property: value} the cascade gives `el` itself (nothing inherited)."""
        keys = [None, el.name, f"#{el.get('id')}"]
        keys += [f".{c}" for c in el.get("class") or ()]
        hits = []
        for key in keys:
            for spec, order, parts, decls in self._by_key.get(key, ()):
                if not _matches(el, parts[-1]):
                    continue
                rest = list(parts[:-1])
                if rest:
                    for ancestor in el.parents:
                        if _matches(ancestor, rest[-1]):
                            rest.pop()
                            if not rest:
                                break
                if not rest:
                    hits.append((spec, order, decls))
        out = {}
        for _, _, decls in sorted(hits, key=lambda h: h[:2]):
            out.update(decls)
        if el.get("style"):
            out.update(_declarations(el["style"]))
        return out

    def style(self, el, parent):
        """`el`'s computed style, given its parent's."""
        italic, bold, caps, shift, size = parent
        italic = italic or el.name in _ITALIC_TAGS
        bold = bold or el.name in _BOLD_TAGS or el.name in _HEADING_SIZES
        shift = el.name if el.name in ("sup", "sub") else shift
        size *= _HEADING_SIZES.get(el.name, 1.0)
        d = self.declared(el)
        for word in d.get("font", "").split("/")[0].split():
            if word in ("italic", "oblique"):
                italic = True
            elif word == "bold":
                bold = True
            elif word == "small-caps":
                caps = True
            elif _SIZE.match(word) or word in _KEYWORD_SIZES:
                size = _size(word, parent.size)
        if (v := d.get("font-style")) and v != "inherit":
            italic = v.startswith(("italic", "oblique"))
        if (v := d.get("font-weight")) and v not in ("inherit", "lighter"):
            bold = v in ("bold", "bolder") or (v.isdigit() and int(v) >= 600)
        if v := d.get("font-variant-caps") or d.get("font-variant"):
            caps = "small-caps" in v or (v == "inherit" and parent.caps)
        if v := d.get("vertical-align"):
            shift = {"super": "sup", "sub": "sub", "baseline": None}.get(v, shift)
        if v := d.get("font-size"):
            size = _size(v, parent.size)
        return Style(italic, bold, caps, shift, size)
