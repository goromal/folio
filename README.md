# folio

Book Study Companion — an e-book reader (Electron desktop + web) and MCP server that lets
a human and an LLM agent collaborate on ingesting books and building study materials.

A single per-machine backend service over one SQLite database is the source of truth; the
web UI, the desktop shell, and the MCP server are all clients of it. Packaged and deployed
by [anixpkgs](https://github.com/goromal/anixpkgs) (consumed as a non-flake input, like
`flasks`), on graphical machines only.

## Layout

| Dir | Stack | Purpose |
| --- | --- | --- |
| `backend/` | Python (FastAPI) | Data model, SQLite schema, EPUB ingestion, CRUD + FTS5 search API. Source of truth. |
| `frontend/` | TypeScript SPA | Reader (side-by-side block-flow, cross-page selection), markup tools, notes view. Served at `/folio/`, calling the API at `/folio/api/` (the same routes as the backend's root). |
| `desktop/` | Electron | Thin shell that loads the local served SPA (full parity with web). |
| `mcp/` | Python | MCP server over the backend API: nav/search, notes/passages/links, summaries, Notion export. |

## Links

Every passage and paragraph has an address, on any machine's folio:

- `https://<host>/folio/#/passage/<id>` opens a passage and its notes;
- `https://<host>/folio/#/block/<id>` opens a paragraph.

Copied links, and those the MCP server gives agents, use `FOLIO_PUBLIC_URL` (the hub).
`folio://passage/<id>` and `folio://block/<id>` open the desktop app instead, or the hub in
the browser if this machine's folio doesn't answer or doesn't have the passage. Ids are never
reused, so a link to something deleted says so. Deleting a book breaks its links, even if the
book is added again.

## Data model

Books are ingested into **block-structured normalized text** (ordered typed blocks per
chapter). Passages/highlights/notes/tags/links anchor to `(block_id, offset)` ranges, so
pagination and text size are purely presentational. See the architecture design in the
workspace `sources/docs/folio-architecture.md`.
