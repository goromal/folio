from typing import Optional
from pydantic import BaseModel


class BookOut(BaseModel):
    id: int
    title: str
    author: Optional[str] = None
    created_at: Optional[str] = None
    last_read_at: Optional[str] = None
    shelf_ids: list[int] = []
    # The original EPUB is stored, i.e. the text has its formatting.
    has_source: bool = False


class UploadOut(BookOut):
    # False when the EPUB was already in the library: its formatting was refreshed.
    created: bool


class ShelfIn(BaseModel):
    name: str


class ShelfOut(BaseModel):
    id: int
    name: str
    book_count: int = 0


class BookShelvesIn(BaseModel):
    shelf_ids: list[int]


class ChapterOut(BaseModel):
    id: int
    title: str
    order_idx: int
    parent_id: Optional[int] = None
    first_block_id: Optional[int] = None


class ImageOut(BaseModel):
    src: str
    width: int   # natural size, px
    height: int
    css_width: Optional[str] = None  # the width the book asks for: "30%", "12em", "80px"
    alt: str
    # Inline: in the text at character `off`. Otherwise on its own, before the text
    # (off = 0) or after it.
    off: int
    inline: bool


class BlockOut(BaseModel):
    id: int
    chapter_id: Optional[int]
    order_idx: int
    type: str
    text: str
    level: Optional[int] = None
    marks: list[tuple[int, int, str]] = []
    images: list[ImageOut] = []


class BlockPlaceOut(BaseModel):
    id: int
    book_id: int
    chapter_id: Optional[int]


class ConfigOut(BaseModel):
    public_url: Optional[str]


class SearchHit(BaseModel):
    block_id: int
    book_id: int
    chapter_id: Optional[int]
    snippet: str


class PassageIn(BaseModel):
    book_id: int
    start_block: int
    start_off: int
    end_block: int
    end_off: int


class PassageOut(BaseModel):
    id: int
    book_id: int
    start_block: int
    start_off: int
    end_block: int
    end_off: int


class HighlightIn(BaseModel):
    color: str = "yellow"


class NoteIn(BaseModel):
    body: str
    passage_id: Optional[int] = None
    chapter_id: Optional[int] = None
    book_id: Optional[int] = None


class NoteUpdate(BaseModel):
    body: str


class TagIn(BaseModel):
    name: str


class LinkIn(BaseModel):
    to_passage: int
    note: Optional[str] = None


class SummaryIn(BaseModel):
    scope: str
    scope_id: int
    body: str
    generated_by: str = "user"


class SummaryUpdate(BaseModel):
    body: str
    generated_by: str | None = None


class FocusIn(BaseModel):
    block_id: int


class PositionIn(BaseModel):
    chapter_id: Optional[int] = None
    block_id: Optional[int] = None


class PositionOut(BaseModel):
    book_id: int
    chapter_id: Optional[int] = None
    block_id: Optional[int] = None
    updated_at: str


class ReadingActivityIn(BaseModel):
    seconds: int


class LeaseHolderIn(BaseModel):
    holder: str


class DeletionImpactOut(BaseModel):
    id: int
    title: str
    author: str | None = None
    passages: int
    highlights: int
    notes: int
    tags: int
