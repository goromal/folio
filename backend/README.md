# folio-backend

The folio source-of-truth service: SQLite schema, EPUB ingestion, study-material
CRUD, FTS5 search, and a FastAPI HTTP API. Consumed by the web SPA, the Electron
shell, the MCP server, and (read-only over wormhole) the Tester.

## Run

    FOLIO_DB=/var/lib/folio/folio.db FOLIO_PORT=8000 folio-backend

Env vars: `FOLIO_DB` (default `/var/lib/folio/folio.db`), `FOLIO_HOST`
(default `127.0.0.1`), `FOLIO_PORT` (default `8000`).

## Test

    nix-shell -p 'python313.withPackages(ps: with ps; [ fastapi uvicorn ebooklib beautifulsoup4 pydantic httpx python-multipart werkzeug websockets ])' \
      --run 'cd backend && python -m unittest discover -s tests -v'

## API surface

- `GET  /health`
- `POST /books` (EPUB upload; if the book is already in the library, refreshes its formatting in place and returns `created: false`) · `POST /books/{id}/formatting` (apply an EPUB's formatting to that book; `422` if the text doesn't match) · `GET /books` · `GET /books/{id}/toc`
- `GET /books/{id}/deletion-impact` (title + annotation counts) · `DELETE /books/{id}?confirm_title=` — refused with `428` unless `confirm_title` is the exact title; a `books` trigger also blocks unconfirmed raw SQL deletes
- `GET/POST /shelves` · `PUT/DELETE /shelves/{id}` · `PUT /books/{id}/shelves` (replace a book's shelf set; `GET /books` returns `shelf_ids`, `created_at`, `last_read_at`)
- `GET /books/{id}/images/{image_id}` (a picture, read out of the stored EPUB; blocks list theirs under `images`)
- `GET  /books/{id}/blocks[?chapter_id=]` · `GET /books/{id}/blocks/search?q=`
- `POST /passages` · `GET /passages` (all books, enriched like `/books/{id}/passages`) · `GET /passages/{id}` (with highlights/notes/tags)
- `POST /passages/{id}/highlights` · `POST /notes` · `PUT /notes/{id}` · `POST /passages/{id}/tags`
- `POST/GET /passages/{id}/links`
- `POST /summaries` · `GET /summaries?scope=&scope_id=`
- `POST /books/{id}/reading-activity` (visible seconds before a user page turn, 15–120)

`folio-reading-report --db-path /var/lib/folio/folio.db --report-date YYYY-MM-DD`
prints `partial` after at least five page turns and ten credited minutes on that
local day, otherwise `none`. ATS checks the previous seven days at 05:00 so a
spoke's activity can arrive after its database syncs back to the hub. No activity
is inferred from opening a book, restoring a position, or agent navigation.

With `--shelf NAME` it instead prints `full` if any book on that shelf had a page
turn, saved position change, new passage, or new note that day, otherwise `none`.
Passages and notes count whether they came from the reader or the agent. An
unknown shelf is an error, so renaming one cannot silently stop the credit.
