import asyncio
import json
import os
import socket
import sqlite3
import tempfile

import httpx

from fastapi import FastAPI, Depends, UploadFile, File, HTTPException, Response
from fastapi.responses import StreamingResponse, FileResponse
from starlette.background import BackgroundTask

from folio_backend import epub_images, formatting, ingest, search as search_mod, store
from folio_backend import lease as lease_mod
from folio_backend.lease import LeaseEnforcementMiddleware
from folio_backend.api_prefix import ApiPrefixMiddleware
from folio_backend.db import connect, init_db
from folio_backend.models import (
    BookOut, UploadOut, ChapterOut, BlockOut, BlockPlaceOut, ConfigOut, SearchHit,
    PassageIn, PassageOut, HighlightIn, NoteIn, NoteUpdate, TagIn,
    LinkIn, SummaryIn, SummaryUpdate, FocusIn, PositionIn, PositionOut, ReadingActivityIn, LeaseHolderIn,
    ShelfIn, ShelfOut, BookShelvesIn, DeletionImpactOut,
)
from folio_backend.view import ViewState, focus_event_stream, ChangeBroadcastMiddleware


def create_app(db_path, static_dir=None):
    conn = connect(db_path)
    init_db(conn)
    formatting.update_stored(conn)
    conn.close()
    app = FastAPI(title="folio-backend")
    app.state.db_path = db_path
    app.state.view = ViewState()
    app.state.machine = os.environ.get("FOLIO_MACHINE", socket.gethostname())
    app.state.is_hub = os.environ.get("FOLIO_IS_HUB", "").lower() in ("1", "true", "yes")
    app.state.dblock = asyncio.Lock()
    machine = app.state.machine
    is_hub = app.state.is_hub
    app.add_middleware(ChangeBroadcastMiddleware, view=app.state.view)
    enforce = is_hub or bool(os.environ.get("FOLIO_HUB_HOST"))
    if enforce:
        app.add_middleware(LeaseEnforcementMiddleware, db_path=db_path, machine=machine)
    app.add_middleware(ApiPrefixMiddleware)  # last added = outermost

    def db():
        conn = connect(db_path)
        try:
            yield conn
        finally:
            conn.close()

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/config", response_model=ConfigOut)
    def config():
        """public_url: where links to this library should point (the hub's folio, ending in
        a slash), so a link copied on any machine opens on all of them."""
        return {"public_url": os.environ.get("FOLIO_PUBLIC_URL") or None}

    # ---- books ----
    def _with_upload(file, fn):
        """Run fn(path) on the uploaded file, saved to a temp path for its duration."""
        suffix = os.path.splitext(file.filename or "")[1] or ".epub"
        tmp = tempfile.NamedTemporaryFile(suffix=suffix, delete=False)
        try:
            tmp.write(file.file.read())
            tmp.close()
            return fn(tmp.name)
        finally:
            os.unlink(tmp.name)

    @app.post("/books", status_code=201, response_model=UploadOut)
    def upload_book(file: UploadFile = File(...), conn=Depends(db)):
        book_id, created = _with_upload(file, lambda p: formatting.add_or_refresh(conn, p))
        return dict(store.list_books(conn, book_id)[0], created=created)

    @app.post("/books/{book_id}/formatting", response_model=BookOut)
    def refresh_formatting(book_id: int, file: UploadFile = File(...), conn=Depends(db)):
        """Apply an EPUB's formatting to a book already in the library, in place."""
        if not store.list_books(conn, book_id):
            raise HTTPException(404, "book not found")
        try:
            _with_upload(file, lambda p: formatting.refresh_from_file(conn, book_id, p))
        except formatting.NotTheSameBook as e:
            raise HTTPException(422, str(e))
        return store.list_books(conn, book_id)[0]

    @app.get("/books", response_model=list[BookOut])
    def list_books(conn=Depends(db)):
        return store.list_books(conn)

    # ---- shelves (library organization) ----
    def _shelf_name(body):
        name = body.name.strip()
        if not name:
            raise HTTPException(422, "shelf name must not be empty")
        return name

    @app.get("/shelves", response_model=list[ShelfOut])
    def list_shelves_ep(conn=Depends(db)):
        return [dict(r) for r in store.list_shelves(conn)]

    @app.post("/shelves", status_code=201, response_model=ShelfOut)
    def create_shelf_ep(body: ShelfIn, conn=Depends(db)):
        try:
            shelf_id = store.create_shelf(conn, _shelf_name(body))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "a shelf with that name already exists")
        return dict(store.get_shelf(conn, shelf_id))

    @app.put("/shelves/{shelf_id}", response_model=ShelfOut)
    def rename_shelf_ep(shelf_id: int, body: ShelfIn, conn=Depends(db)):
        if store.get_shelf(conn, shelf_id) is None:
            raise HTTPException(404, "shelf not found")
        try:
            store.rename_shelf(conn, shelf_id, _shelf_name(body))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "a shelf with that name already exists")
        return dict(store.get_shelf(conn, shelf_id))

    @app.delete("/shelves/{shelf_id}", status_code=204)
    def delete_shelf_ep(shelf_id: int, conn=Depends(db)):
        store.delete_shelf(conn, shelf_id)

    @app.put("/books/{book_id}/shelves", response_model=BookOut)
    def set_book_shelves_ep(book_id: int, body: BookShelvesIn, conn=Depends(db)):
        if not store.list_books(conn, book_id):
            raise HTTPException(404, "book not found")
        try:
            store.set_book_shelves(conn, book_id, body.shelf_ids)
        except sqlite3.IntegrityError:
            conn.rollback()
            raise HTTPException(404, "shelf not found")
        return store.list_books(conn, book_id)[0]

    @app.get("/books/{book_id}/toc", response_model=list[ChapterOut])
    def book_toc(book_id: int, conn=Depends(db)):
        rows = conn.execute(
            "SELECT id, title, order_idx, parent_id, "
            "(SELECT id FROM blocks WHERE chapter_id = chapters.id "
            " ORDER BY order_idx LIMIT 1) AS first_block_id "
            "FROM chapters WHERE book_id = ? ORDER BY order_idx", (book_id,)).fetchall()
        if not rows:
            exists = conn.execute("SELECT 1 FROM books WHERE id = ?",
                                 (book_id,)).fetchone()
            if not exists:
                raise HTTPException(404, "book not found")
        return [dict(r) for r in rows]

    # ---- blocks ----
    @app.get("/books/{book_id}/blocks", response_model=list[BlockOut])
    def list_blocks(book_id: int, chapter_id: int | None = None, conn=Depends(db)):
        if chapter_id is None:
            rows = conn.execute(
                "SELECT id, chapter_id, order_idx, type, text, level, marks FROM blocks "
                "WHERE book_id = ? ORDER BY order_idx", (book_id,)).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, chapter_id, order_idx, type, text, level, marks FROM blocks "
                "WHERE book_id = ? AND chapter_id = ? ORDER BY order_idx",
                (book_id, chapter_id)).fetchall()
        images = store.images_by_block(conn, book_id, chapter_id)
        return [dict(r, marks=json.loads(r["marks"] or "[]"), images=images.get(r["id"], []))
                for r in rows]

    @app.get("/blocks/{block_id}", response_model=BlockPlaceOut)
    def get_block_place(block_id: int, conn=Depends(db)):
        """Where a block is, to open a link that names only the block."""
        row = conn.execute("SELECT id, book_id, chapter_id FROM blocks WHERE id = ?",
                           (block_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "block not found")
        return dict(row)

    @app.get("/books/{book_id}/images/{image_id}", response_class=Response)
    def get_image(book_id: int, image_id: int, conn=Depends(db)):
        """A picture, read out of the book's stored EPUB."""
        row = conn.execute("SELECT path, media_type FROM book_images "
                           "WHERE id = ? AND book_id = ?", (image_id, book_id)).fetchone()
        if row is None:
            raise HTTPException(404, "image not found")
        return Response(
            epub_images.read_from_source(conn, book_id, row["path"]),
            media_type=row["media_type"],
            headers={
                # The URL carries the file's checksum, so what it names never changes.
                "Cache-Control": "private, max-age=31536000, immutable",
                # An SVG opened on its own could otherwise run scripts as folio.
                "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
                "X-Content-Type-Options": "nosniff"})

    @app.get("/books/{book_id}/blocks/search", response_model=list[SearchHit])
    def search_blocks_ep(book_id: int, q: str, limit: int = 20, conn=Depends(db)):
        return search_mod.search_blocks(conn, q, limit=limit, book_id=book_id)

    # ---- passages + attachments ----
    @app.post("/passages", status_code=201, response_model=PassageOut)
    def create_passage_ep(p: PassageIn, conn=Depends(db)):
        pid = store.create_passage(conn, p.book_id, p.start_block, p.start_off,
                                   p.end_block, p.end_off)
        return dict(store.get_passage(conn, pid))

    @app.get("/passages/{passage_id}")
    def get_passage_ep(passage_id: int, conn=Depends(db)):
        p = store.get_passage(conn, passage_id)
        if p is None:
            raise HTTPException(404, "passage not found")
        highlights = conn.execute(
            "SELECT id, color FROM highlights WHERE passage_id = ? ORDER BY id",
            (passage_id,)).fetchall()
        notes = conn.execute(
            "SELECT id, body, created_at, updated_at FROM notes "
            "WHERE passage_id = ? ORDER BY id", (passage_id,)).fetchall()
        tags = store.get_passage_tags(conn, passage_id)
        start = conn.execute(
            "SELECT chapter_id FROM blocks WHERE id = ?", (p["start_block"],)).fetchone()
        result = dict(p)
        result["chapter_id"] = start["chapter_id"] if start else None
        result["highlights"] = [dict(h) for h in highlights]
        result["notes"] = [dict(n) for n in notes]
        result["tags"] = [dict(t) for t in tags]
        return result

    @app.post("/passages/{passage_id}/highlights", status_code=201)
    def add_highlight_ep(passage_id: int, h: HighlightIn, conn=Depends(db)):
        hid = store.add_highlight(conn, passage_id, color=h.color)
        return {"id": hid}

    @app.post("/notes", status_code=201)
    def add_note_ep(n: NoteIn, conn=Depends(db)):
        try:
            nid = store.add_note(conn, n.body, passage_id=n.passage_id,
                                 chapter_id=n.chapter_id, book_id=n.book_id)
        except Exception as e:
            raise HTTPException(400, f"invalid note scope: {e}")
        return {"id": nid}

    @app.put("/notes/{note_id}", status_code=200)
    def update_note_ep(note_id: int, n: NoteUpdate, conn=Depends(db)):
        store.update_note(conn, note_id, n.body)
        return {"id": note_id}

    @app.post("/passages/{passage_id}/tags", status_code=201)
    def tag_passage_ep(passage_id: int, t: TagIn, conn=Depends(db)):
        tag_id = store.add_tag(conn, t.name)
        store.tag_passage(conn, passage_id, tag_id)
        return {"tag_id": tag_id}

    # ---- links + summaries ----
    @app.post("/passages/{passage_id}/links", status_code=201)
    def create_link_ep(passage_id: int, link: LinkIn, conn=Depends(db)):
        lid = store.link_passages(conn, passage_id, link.to_passage, note=link.note)
        return {"id": lid}

    @app.get("/passages/{passage_id}/links")
    def list_links_ep(passage_id: int, conn=Depends(db)):
        return [dict(r) for r in store.get_links(conn, passage_id)]

    @app.post("/summaries", status_code=201)
    def create_summary_ep(s: SummaryIn, conn=Depends(db)):
        sid = store.create_summary(conn, s.scope, s.scope_id, s.body,
                                   generated_by=s.generated_by)
        return {"id": sid}

    @app.get("/summaries")
    def list_summaries_ep(scope: str, scope_id: int, conn=Depends(db)):
        return [dict(r) for r in store.get_summaries(conn, scope, scope_id)]

    @app.put("/summaries/{summary_id}", status_code=200)
    def update_summary_ep(summary_id: int, s: SummaryUpdate, conn=Depends(db)):
        store.update_summary(conn, summary_id, s.body, s.generated_by)
        return {"id": summary_id}

    # ---- annotation lists (MCP + notes view) ----
    @app.get("/books/{book_id}/notes")
    def list_book_notes(book_id: int, chapter_id: int | None = None, conn=Depends(db)):
        if chapter_id is not None:
            rows = conn.execute(
                "SELECT id, passage_id, chapter_id, book_id, body, created_at, updated_at "
                "FROM notes WHERE chapter_id = ? ORDER BY id", (chapter_id,)).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, passage_id, chapter_id, book_id, body, created_at, updated_at "
                "FROM notes WHERE book_id = ? "
                "OR passage_id IN (SELECT id FROM passages WHERE book_id = ?) "
                "OR chapter_id IN (SELECT id FROM chapters WHERE book_id = ?) "
                "ORDER BY id", (book_id, book_id, book_id)).fetchall()
        return [dict(r) for r in rows]

    @app.get("/books/{book_id}/passages")
    def list_book_passages(book_id: int, conn=Depends(db)):
        prows = conn.execute(
            "SELECT * FROM passages WHERE book_id = ? ORDER BY id", (book_id,)).fetchall()
        return _enrich_passages(conn, prows)

    # Every passage across all books — the global notes & tags view.
    @app.get("/passages")
    def list_all_passages(conn=Depends(db)):
        prows = conn.execute("SELECT * FROM passages ORDER BY book_id, id").fetchall()
        return _enrich_passages(conn, prows)

    def _enrich_passages(conn, prows):
        result = []
        for p in prows:
            pid = p["id"]
            highlights = conn.execute(
                "SELECT id, color FROM highlights WHERE passage_id = ? ORDER BY id",
                (pid,)).fetchall()
            notes = conn.execute(
                "SELECT id, body, created_at, updated_at FROM notes "
                "WHERE passage_id = ? ORDER BY id", (pid,)).fetchall()
            tags = store.get_passage_tags(conn, pid)
            sb = conn.execute(
                "SELECT chapter_id, text FROM blocks WHERE id = ?", (p["start_block"],)).fetchone()
            link_count = conn.execute(
                "SELECT COUNT(*) c FROM passage_links "
                "WHERE from_passage = ? OR to_passage = ?", (pid, pid)).fetchone()["c"]
            d = dict(p)
            d["highlights"] = [dict(h) for h in highlights]
            d["notes"] = [dict(n) for n in notes]
            d["tags"] = [dict(t) for t in tags]
            d["chapter_id"] = sb["chapter_id"] if sb else None
            d["preview"] = (sb["text"][p["start_off"]:p["start_off"] + 200] if sb else "")
            d["link_count"] = link_count
            result.append(d)
        return result

    @app.get("/books/{book_id}/summaries")
    def list_book_summaries(book_id: int, conn=Depends(db)):
        rows = conn.execute(
            "SELECT * FROM summaries WHERE (scope = 'book' AND scope_id = ?) "
            "OR (scope = 'chapter' AND scope_id IN "
            "(SELECT id FROM chapters WHERE book_id = ?)) ORDER BY id",
            (book_id, book_id)).fetchall()
        return [dict(r) for r in rows]

    # ---- deletes ----
    def _deletion_impact(book_id, conn):
        impact = store.book_deletion_impact(conn, book_id)
        if impact is None:
            raise HTTPException(404, "no such book")
        return impact

    @app.get("/books/{book_id}/deletion-impact", response_model=DeletionImpactOut)
    def book_deletion_impact_ep(book_id: int, conn=Depends(db)):
        return _deletion_impact(book_id, conn)

    @app.delete("/books/{book_id}", status_code=204)
    def delete_book_ep(book_id: int, confirm_title: str | None = None, conn=Depends(db)):
        impact = _deletion_impact(book_id, conn)
        if confirm_title != impact["title"]:
            raise HTTPException(428, detail={
                "message": (
                    "Not deleted. Deleting a book is permanent and destroys the "
                    "annotations counted here. If you are an agent, STOP: show the user "
                    "this title and these counts, and continue only if they explicitly "
                    "approve deleting this specific book. Then repeat the request with "
                    "confirm_title set to the book's exact title."),
                "would_delete": impact,
            })
        store.delete_book(conn, book_id, confirm_title)

    @app.delete("/passages/{passage_id}", status_code=204)
    def delete_passage_ep(passage_id: int, conn=Depends(db)):
        store.delete_passage(conn, passage_id)

    @app.delete("/highlights/{highlight_id}", status_code=204)
    def delete_highlight_ep(highlight_id: int, conn=Depends(db)):
        store.delete_highlight(conn, highlight_id)

    @app.delete("/notes/{note_id}", status_code=204)
    def delete_note_ep(note_id: int, conn=Depends(db)):
        store.delete_note(conn, note_id)

    @app.delete("/passages/{passage_id}/tags/{tag_id}", status_code=204)
    def untag_passage_ep(passage_id: int, tag_id: int, conn=Depends(db)):
        store.untag_passage(conn, passage_id, tag_id)

    @app.delete("/links/{link_id}", status_code=204)
    def delete_link_ep(link_id: int, conn=Depends(db)):
        store.delete_link(conn, link_id)

    @app.delete("/summaries/{summary_id}", status_code=204)
    def delete_summary_ep(summary_id: int, conn=Depends(db)):
        store.delete_summary(conn, summary_id)

    # ---- agent companion config (shared by the terminal proxy and the API router) ----
    _agents = tuple(os.environ.get("FOLIO_AGENTS", "").replace(",", " ").split())
    _agent_secrets = os.environ.get("FOLIO_AGENT_SECRETS", "")
    _companion = bool(_agents and _agent_secrets)
    _agent_auth = None
    if _companion:
        from folio_backend.agent_auth import AgentAuth, load_secrets
        _key, _pwhash = load_secrets(_agent_secrets)
        _agent_auth = AgentAuth(_key, _pwhash)

    # ---- agent terminal proxy: MUST precede the /folio static mount so StaticFiles
    # does not shadow it. Lets the Electron desktop (which loads the SPA from the
    # backend, bypassing nginx) reach ttyd. ----
    _terminal_origin = os.environ.get("FOLIO_AGENT_TERMINAL_ORIGIN", "")
    if _companion and _terminal_origin:
        from folio_backend.agent_proxy import register_agent_terminal_proxy
        register_agent_terminal_proxy(app, _agent_auth, _terminal_origin)

    # ---- serve built SPA at /folio (env-gated) ----
    resolved_static = static_dir or os.environ.get("FOLIO_STATIC_DIR")
    if resolved_static and os.path.isdir(resolved_static):
        from fastapi.staticfiles import StaticFiles
        app.mount("/folio", StaticFiles(directory=resolved_static, html=True),
                  name="folio")

    # ---- agent companion API (env-gated) ----
    if _companion:
        from folio_backend.agent import AgentSessions
        from folio_backend.agent_router import create_agent_router
        _spool = os.path.abspath(os.environ.get("FOLIO_AGENT_SPOOL", "/tmp/folio-agent"))
        os.makedirs(_spool, mode=0o700, exist_ok=True)
        _sessions = AgentSessions(
            agents=_agents, spool_dir=_spool,
            tmux_bin=os.environ.get("FOLIO_AGENT_TMUX", "tmux"),
            config=os.environ.get("FOLIO_AGENT_TMUX_CONFIG") or None,
            session_command=os.environ.get(
                "FOLIO_AGENT_SESSION_CMD", "folio-agent-session"),
            send_command=os.environ.get("FOLIO_AGENT_SEND_CMD", "agent-send"),
        )
        app.include_router(create_agent_router(_agent_auth, _sessions))

    # ---- agent view-follow ----
    @app.post("/view/focus")
    async def set_view_focus(body: FocusIn, conn=Depends(db)):
        row = conn.execute(
            "SELECT book_id, chapter_id FROM blocks WHERE id = ?", (body.block_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "block not found")
        return await app.state.view.publish(row["book_id"], row["chapter_id"], body.block_id)

    @app.get("/view/stream")
    async def view_stream():
        return StreamingResponse(
            focus_event_stream(app.state.view), media_type="text/event-stream")

    # ---- reading position (persisted; excluded from 'changed' broadcast) ----
    @app.put("/books/{book_id}/position", response_model=PositionOut)
    def save_position_ep(book_id: int, p: PositionIn, conn=Depends(db)):
        try:
            store.save_position(conn, book_id, p.chapter_id, p.block_id)
        except sqlite3.IntegrityError:
            raise HTTPException(404, "book not found")
        return dict(store.get_position(conn, book_id))

    @app.get("/books/{book_id}/position")
    def get_position_ep(book_id: int, conn=Depends(db)):
        row = store.get_position(conn, book_id)
        return dict(row) if row else None

    @app.get("/position")
    def get_last_position_ep(conn=Depends(db)):
        row = store.get_last_position(conn)
        return dict(row) if row else None

    @app.post("/books/{book_id}/reading-activity", status_code=204)
    def record_reading_activity_ep(book_id: int, activity: ReadingActivityIn, conn=Depends(db)):
        if not 15 <= activity.seconds <= 120:
            raise HTTPException(422, "reading time must be between 15 and 120 seconds")
        try:
            store.record_reading_activity(conn, book_id, activity.seconds)
        except sqlite3.IntegrityError:
            raise HTTPException(404, "book not found")

    # ---- hub role: lock server + DB transfer (only when FOLIO_IS_HUB) ----
    if is_hub:
        @app.get("/hub/lease")
        def hub_lease_status(conn=Depends(db)):
            return lease_mod.get_holder(conn)

        @app.post("/hub/lease/acquire")
        def hub_lease_acquire(body: LeaseHolderIn, conn=Depends(db)):
            if lease_mod.acquire(conn, body.holder):
                return lease_mod.get_holder(conn)
            raise HTTPException(423, detail=lease_mod.get_holder(conn))

        @app.post("/hub/lease/steal")
        def hub_lease_steal(body: LeaseHolderIn, conn=Depends(db)):
            lease_mod.steal(conn, body.holder)
            return lease_mod.get_holder(conn)

        @app.post("/hub/lease/release")
        def hub_lease_release(body: LeaseHolderIn, conn=Depends(db)):
            lease_mod.release(conn, body.holder, force=False)
            return lease_mod.get_holder(conn)

        def _require_holder(holder, conn):
            if lease_mod.get_holder(conn)["holder"] != holder:
                raise HTTPException(423, detail=lease_mod.get_holder(conn))

        @app.get("/hub/db")
        def hub_db_download(holder: str, conn=Depends(db)):
            _require_holder(holder, conn)
            snap = lease_mod.snapshot_db(app.state.db_path)
            return FileResponse(snap, media_type="application/octet-stream",
                                filename="folio.db",
                                background=BackgroundTask(os.unlink, snap))

        @app.post("/hub/db")
        async def hub_db_upload(holder: str, file: UploadFile = File(...)):
            data = await file.read()

            def _apply():
                conn = connect(app.state.db_path)
                try:
                    _require_holder(holder, conn)
                finally:
                    conn.close()
                fd, tmp = tempfile.mkstemp(suffix=".dbup")
                os.close(fd)
                try:
                    with open(tmp, "wb") as fh:
                        fh.write(data)
                    lease_mod.validate_db(tmp)
                    lease_mod.swap_database(app.state.db_path, tmp)
                finally:
                    if os.path.exists(tmp):
                        os.unlink(tmp)

            try:
                async with app.state.dblock:
                    await asyncio.to_thread(_apply)
            except ValueError as e:
                raise HTTPException(400, f"invalid database upload: {e}")
            return {"status": "ok"}

    # ---- local lease orchestration (all machines) ----
    @app.get("/lease")
    def lease_status(conn=Depends(db)):
        local = lease_mod.get_holder(conn)
        result = {
            "role": "hub" if is_hub else "spoke",
            "held": local["holder"] == machine,
            "holder": local["holder"],
        }
        if not is_hub:
            base = lease_mod.hub_base_url()
            if base:
                try:
                    r = httpx.get(f"{base}/hub/lease", verify=False, timeout=10)
                    result["hubHolder"] = r.json().get("holder")
                except Exception as e:  # hub unreachable -> report, don't crash
                    result["hubError"] = str(e)
        return result

    @app.post("/lease/acquire")
    def lease_acquire(conn=Depends(db)):
        if is_hub:
            if lease_mod.acquire(conn, machine):
                return {"held": True, "holder": machine}
            raise HTTPException(423, detail=lease_mod.get_holder(conn))
        base = lease_mod.hub_base_url()
        if not base:
            raise HTTPException(400, "no hub configured (FOLIO_HUB_HOST unset)")
        # Idempotent: if this machine already holds the lease, we already have the
        # ground-truth DB plus whatever local edits are in progress. Re-pulling
        # would clobber them, so a redundant acquire (e.g. the agent after the
        # human already acquired) is success without touching the DB.
        if lease_mod.get_holder(conn)["holder"] == machine:
            return {"held": True, "holder": machine}
        r = httpx.post(f"{base}/hub/lease/acquire", json={"holder": machine},
                       verify=False, timeout=10)
        if r.status_code == 423:
            raise HTTPException(423, detail=r.json().get("detail"))
        r.raise_for_status()
        dl = httpx.get(f"{base}/hub/db", params={"holder": machine}, verify=False, timeout=120)
        dl.raise_for_status()
        fd, tmp = tempfile.mkstemp(suffix=".dbdl")
        os.close(fd)
        try:
            with open(tmp, "wb") as fh:
                fh.write(dl.content)
            lease_mod.validate_db(tmp)
            lease_mod.swap_database(app.state.db_path, tmp)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
        return {"held": True, "holder": machine}

    @app.post("/lease/release")
    def lease_release(discard: bool = False, conn=Depends(db)):
        if is_hub:
            lease_mod.release(conn, machine, force=False)
            return {"held": False, "holder": None}
        base = lease_mod.hub_base_url()
        if not base:
            raise HTTPException(400, "no hub configured (FOLIO_HUB_HOST unset)")
        if discard:
            httpx.post(f"{base}/hub/lease/release", json={"holder": machine},
                       verify=False, timeout=10).raise_for_status()
            return {"held": False, "holder": None}
        # write-back: free the local row, snapshot, upload; restore local on failure.
        snap = None
        try:
            lease_mod.set_holder(conn, None)
            snap = lease_mod.snapshot_db(app.state.db_path)
            with open(snap, "rb") as fh:
                httpx.post(f"{base}/hub/db", params={"holder": machine},
                           files={"file": ("folio.db", fh, "application/octet-stream")},
                           verify=False, timeout=120).raise_for_status()
        except Exception:
            lease_mod.set_holder(conn, machine)  # roll back; keep editing locally
            raise
        finally:
            if snap and os.path.exists(snap):
                os.unlink(snap)
        return {"held": False, "holder": None}

    return app
