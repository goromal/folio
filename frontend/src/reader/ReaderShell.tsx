import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, subscribeEvents, type Block, type Chapter, type Focus, type Link, type PassageDetail } from '../api/client';
import { useLiveRefresh } from '../api/useLiveRefresh';
import { BlockList } from './BlockList';
import { TocDrawer } from './TocDrawer';
import { Paginator, type PaginatorHandle } from './Paginator';
import { SelectionToolbar } from './SelectionToolbar';
import { turnPage } from './pageTurn';
import { PassagePanel } from './PassagePanel';
import { useSelectionAnchor } from './useSelectionAnchor';
import { paintHighlights } from './highlights';
import { anchorToRange, type PassageAnchor } from './anchors';
import { passageText } from './passageText';
import { useTheme } from '../theme/ThemeProvider';
import type { HighlightColor } from './highlights';
import { usePublicUrl, webLink } from '../links';
import { passageSeed, type AgentSeed } from '../agent/passageSeed';
import styles from './ReaderShell.module.css';

export function ReaderShell({ onDiscuss }: { onDiscuss?: (seed: AgentSeed) => void }) {
  const { bookId } = useParams();
  const id = Number(bookId);
  const [searchParams] = useSearchParams();
  const focusBlockParam = searchParams.get('focus');
  const focusChapterParam = searchParams.get('ch');
  // Set by links from outside the book (OpenLink): a look at a passage, which must not
  // lose the reader's place, so the place moves only once they read on from there.
  const visiting = searchParams.has('visit');
  const passageParam = searchParams.get('passage');
  const publicUrl = usePublicUrl();
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [activeChapter, setActiveChapter] = useState<number | null>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  // The chapter `blocks` belongs to. Lags activeChapter while the next one loads, so the
  // reader keeps showing the old page until the new chapter can replace it in one step.
  const [loadedChapter, setLoadedChapter] = useState<number | null>(null);
  const [passages, setPassages] = useState<PassageDetail[]>([]);
  const [openPassage, setOpenPassage] = useState<PassageDetail | null>(null);
  const [openLinks, setOpenLinks] = useState<Link[]>([]);
  const [allBlocks, setAllBlocks] = useState<Block[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tocOpen, setTocOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth >= 800,
  );

  const flowRef = useRef<HTMLDivElement>(null);
  const selection = useSelectionAnchor(flowRef);
  const { fontSize, font, singlePage } = useTheme(); // a type or layout change has to re-paginate

  const navigate = useNavigate();
  const paginatorRef = useRef<PaginatorHandle>(null);
  const [pendingFocus, setPendingFocus] = useState<(Focus & { visit?: boolean }) | null>(null);
  const [flashBlock, setFlashBlock] = useState<number | null>(null);

  // Persisted reading position: restore on open, save (debounced) on move.
  const restoredRef = useRef(false);            // suppress saves until restore applied
  // Where a user's own chapter change (TOC, or paging past an edge) lands. Set = the new
  // position saves; a restore/agent jump leaves it null and does not.
  const userChapterNav = useRef<'start' | 'end' | null>(null);
  const pagedInto = useRef<1 | -1 | null>(null); // set when a chapter is entered by paging
  const [landAtEnd, setLandAtEnd] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const pageStartedAt = useRef<number | null>(null);

  const savePosition = useCallback((blockId: number | null) => {
    if (blockId == null || !restoredRef.current) return; // no block, or restore not yet applied
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void api.savePosition(id, { chapter_id: activeChapter, block_id: blockId }).catch(() => {});
    }, 500);
  }, [id, activeChapter]);

  useEffect(() => () => clearTimeout(saveTimer.current), []);

  // Count time only while a page is visible. A page turn is the evidence of
  // reading; cap each page at two minutes so an idle tab cannot accrue hours.
  useEffect(() => {
    pageStartedAt.current = blocks.length && !document.hidden ? Date.now() : null;
  }, [id, activeChapter, blocks]);
  useEffect(() => {
    const onVisibility = () => {
      pageStartedAt.current = document.hidden ? null : Date.now();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const creditPage = useCallback(() => {
    const started = pageStartedAt.current;
    pageStartedAt.current = document.hidden ? null : Date.now();
    if (started == null || !restoredRef.current || document.hidden) return;
    const seconds = Math.min(120, Math.floor((Date.now() - started) / 1000));
    if (seconds >= 15) void api.recordReading(id, seconds).catch(() => {});
  }, [id]);

  const onPageTurn = useCallback((blockId: number | null) => {
    savePosition(blockId);
    if (blockId == null) pageStartedAt.current = document.hidden ? null : Date.now();
    else creditPage();
  }, [savePosition, creditPage]);

  // Paging past a chapter's last (or first) page carries on into its neighbour.
  const onPastEdge = useCallback((delta: 1 | -1) => {
    if (loadedChapter !== activeChapter) return; // still loading: don't skip a chapter
    const next = chapters[chapters.findIndex((c) => c.id === activeChapter) + delta];
    if (activeChapter == null || !next) return;
    creditPage();
    userChapterNav.current = delta > 0 ? 'start' : 'end';
    pagedInto.current = delta;
    setActiveChapter(next.id);
  }, [chapters, activeChapter, loadedChapter, creditPage]);

  // On connecting, the stream replays the last agent goto, which must not move the reader
  // off the passage a link just opened.
  const ignoreReplay = useRef(focusBlockParam != null);

  // Live events: focus drives view-follow.
  useEffect(() => {
    return subscribeEvents((e) => {
      if (e.type === 'focus') {
        if (e.replay && ignoreReplay.current) {
          ignoreReplay.current = false;
          return;
        }
        if (e.book_id !== id) {
          // Live-follow a real agent goto to another book, but ignore the stale
          // focus the stream replays on (re)connect -- otherwise opening any book
          // bounces to whatever book was last focused.
          if (!e.replay) navigate(`/book/${e.book_id}`);
          return;
        }
        if (e.chapter_id != null) setActiveChapter(e.chapter_id);
        setPendingFocus(e);
      }
    });
  }, [id, navigate]);

  // Deep link: /book/:id?focus=<block>&ch=<chapter> jumps to a passage.
  useEffect(() => {
    if (!focusBlockParam) return;
    setPendingFocus({
      version: 0, book_id: id,
      chapter_id: focusChapterParam ? Number(focusChapterParam) : null,
      block_id: Number(focusBlockParam),
      visit: visiting,
    });
  }, [id, focusBlockParam, focusChapterParam, visiting]);

  // Once the pending focus's chapter blocks are on screen, turn to the block.
  // A layout effect (not an rAF) so the jump is applied synchronously after the child
  // Paginator has measured — the previous rAF was canceled by this effect's own cleanup
  // when setPendingFocus(null) re-ran it, so goToBlock never fired. The save gate opens
  // only AFTER the jump lands, so the initial page-0 report can't clobber the position.
  useLayoutEffect(() => {
    // Wait for the target chapter's blocks before jumping (the old chapter's are still up).
    if (pendingFocus && blocks.length === 0) return;
    if (pendingFocus?.chapter_id != null && pendingFocus.chapter_id !== loadedChapter) return;
    // Open the save gate even when the chapter has no blocks (e.g. a titlepage): otherwise
    // a book whose first chapter is empty never opens the gate and NOTHING ever saves.
    restoredRef.current = true;
    if (pendingFocus) {
      const target = pendingFocus.block_id;
      paginatorRef.current?.goToBlock(target);
      setFlashBlock(target);
      setPendingFocus(null);
      // Persist a focus jump so it survives reopen. Covers restoring a saved position AND
      // session jumps: clicking a note/passage (?focus deep-link) and an agent moving the
      // reader via the MCP (SSE 'focus'). Saving the exact target (not the reportPageBlock
      // reading) avoids the restore race.
      if (!pendingFocus.visit) savePosition(target);
    }
  }, [pendingFocus, blocks, loadedChapter]);

  // Paged back into this chapter: open it on its last page. Runs before paint, after the
  // Paginator has reset for the new blocks.
  useLayoutEffect(() => {
    if (!landAtEnd) return;
    setLandAtEnd(false);
    paginatorRef.current?.goToEnd();
  }, [landAtEnd]);

  // Clear the flash after a moment.
  useEffect(() => {
    if (flashBlock == null) return;
    const t = setTimeout(() => setFlashBlock(null), 1200);
    return () => clearTimeout(t);
  }, [flashBlock]);

  const refreshPassages = useCallback(async () => {
    try {
      setPassages(await api.listPassages(id));
    } catch (e) {
      setError(String(e));
    }
  }, [id]);

  // Load TOC (reset on book switch), then apply the initial position:
  // ?focus deep-link > saved position > first chapter.
  useEffect(() => {
    let cancelled = false;
    setChapters([]); setActiveChapter(null); setBlocks([]); setLoadedChapter(null); setError(null);
    restoredRef.current = false;
    void (async () => {
      try {
        const [toc, saved] = await Promise.all([
          api.getToc(id),
          focusBlockParam ? Promise.resolve(null) : api.getPosition(id).catch(() => null),
        ]);
        if (cancelled) return;
        setChapters(toc);
        if (focusBlockParam) {
          setActiveChapter(focusChapterParam ? Number(focusChapterParam) : (toc[0]?.id ?? null));
        } else if (saved && saved.chapter_id != null) {
          setActiveChapter(saved.chapter_id);
          if (saved.block_id != null) {
            setPendingFocus({
              version: 0, book_id: id, chapter_id: saved.chapter_id, block_id: saved.block_id,
            });
          }
        } else {
          setActiveChapter(toc[0]?.id ?? null);
        }
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();
    return () => { cancelled = true; };
  }, [id, focusBlockParam, focusChapterParam]);

  // Load chapter blocks.
  useEffect(() => {
    if (activeChapter == null) return;
    let cancelled = false;
    void (async () => {
      try {
        const b = await api.getBlocks(id, activeChapter);
        if (cancelled) return;
        const landing = userChapterNav.current;
        const show = () => {
          if (cancelled) return;
          setBlocks(b);
          setLoadedChapter(activeChapter);
          if (landing) setLandAtEnd(landing === 'end');
        };
        if (pagedInto.current) turnPage(pagedInto.current, show);
        else show();
        pagedInto.current = null;
        // A user-selected chapter saves its first block, so books read by chapter
        // navigation (or with single-page chapters that can't be paged) still persist a
        // position. Restore/agent jumps set pendingFocus instead and don't flag this.
        if (landing) {
          userChapterNav.current = null;
          const block = landing === 'end' ? b[b.length - 1] : b[0];
          if (restoredRef.current && block) savePosition(block.id);
        }
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();
    return () => { cancelled = true; };
  }, [id, activeChapter]);

  // All blocks (whole book) — resolves link/passage preview text across chapters
  // (the paginator's `blocks` only holds the active chapter).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const b = await api.getBlocks(id);
        if (!cancelled) setAllBlocks(b);
      } catch {
        /* previews just fall back to "passage N" */
      }
    })();
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => { void refreshPassages(); }, [refreshPassages]);

  // Repaint whenever the rendered blocks or the passage set changes.
  useEffect(() => {
    if (flowRef.current) paintHighlights(flowRef.current, passages);
  }, [passages, blocks]);

  async function createPassageFrom(anchor: PassageAnchor): Promise<number> {
    const p = await api.createPassage({ book_id: id, ...anchor });
    return p.id;
  }

  async function highlight(color: HighlightColor) {
    if (!selection) return;
    try {
      const pid = await createPassageFrom(selection.anchor);
      await api.addHighlight(pid, color);
      window.getSelection()?.removeAllRanges();
      await refreshPassages();
    } catch (e) { setError(String(e)); }
  }

  async function openPassageById(pid: number) {
    const [detail, links] = await Promise.all([api.getPassage(pid), api.getLinks(pid)]);
    setOpenLinks(links);
    setOpenPassage(detail);
  }

  // A link to a passage opens its notes too.
  useEffect(() => {
    if (passageParam) openPassageById(Number(passageParam)).catch((e) => setError(String(e)));
  }, [passageParam]);

  // Agent edits, and those from other devices, show up in the page and the open panel.
  // The panel keeps its own drafts, so replacing its passage loses no typing.
  const openPassageId = useRef<number | null>(null);
  openPassageId.current = openPassage?.id ?? null;
  useLiveRefresh(() => {
    void refreshPassages();
    const pid = openPassageId.current;
    if (pid == null) return;
    void Promise.all([api.getPassage(pid), api.getLinks(pid)]).then(([detail, links]) => {
      if (openPassageId.current !== pid) return; // closed or switched meanwhile
      setOpenLinks(links);
      setOpenPassage(detail);
    }).catch((e) => {
      const deleted = e instanceof Error && e.message.startsWith('404');
      if (deleted && openPassageId.current === pid) setOpenPassage(null);
    });
  });

  async function quickCreateAndOpen(anchor: PassageAnchor) {
    const pid = await createPassageFrom(anchor);
    await api.addHighlight(pid, 'yellow');
    await refreshPassages();
    window.getSelection()?.removeAllRanges();
    await openPassageById(pid);
  }

  // Open the panel for the passage under a click on a painted highlight.
  // Typed to just the fields used, so no React namespace import is needed.
  function onFlowClick(e: { clientX: number; clientY: number }) {
    const cr = (document as unknown as {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    }).caretRangeFromPoint?.(e.clientX, e.clientY);
    if (!cr || !flowRef.current) return;
    for (const p of passages) {
      const r = anchorToRange(flowRef.current, p);
      if (r && r.isPointInRange(cr.startContainer, cr.startOffset)) {
        void openPassageById(p.id);
        return;
      }
    }
  }

  const linkTargets = openPassage
    ? passages
        .filter((p) => p.id !== openPassage.id)
        .map((p) => ({
          id: p.id,
          preview: passageText(allBlocks, p).slice(0, 80) || `passage ${p.id}`,
          chapter: chapters.find((c) => c.id === p.chapter_id)?.title ?? null,
        }))
    : [];

  return (
    <div className={styles.reader} data-toc={tocOpen ? 'open' : 'closed'}>
      {tocOpen && (
        <aside className={styles.toc}>
          <TocDrawer
            chapters={chapters}
            activeId={activeChapter}
            onSelect={(cid) => { userChapterNav.current = 'start'; pagedInto.current = null; setActiveChapter(cid); }}
          />
        </aside>
      )}
      <section className={styles.content}>
        <div className={styles.contentBar}>
          <button
            type="button"
            className={styles.tocToggle}
            aria-label={tocOpen ? 'Hide contents' : 'Show contents'}
            aria-expanded={tocOpen}
            onClick={() => setTocOpen((o) => !o)}
          >
            ☰
          </button>
          <RouterLink to={`/book/${id}/notes`} className={styles.notesLink}>
            Notes
          </RouterLink>
        </div>
        {error && <p role="alert">{error}</p>}
        <div ref={flowRef} onClick={onFlowClick} className={styles.page}>
          <Paginator
            ref={paginatorRef}
            resetKey={loadedChapter}
            onPageBlock={onPageTurn}
            onPastEdge={onPastEdge}
            fontSize={fontSize}
            font={font}
            singlePage={singlePage}
          >
            <BlockList blocks={blocks} flashBlockId={flashBlock} />
          </Paginator>
        </div>
      </section>

      {selection && (
        <SelectionToolbar
          rect={selection.rect}
          onHighlight={highlight}
          onNote={() => void quickCreateAndOpen(selection.anchor)}
          onTag={() => void quickCreateAndOpen(selection.anchor)}
          link={webLink(publicUrl, 'block', selection.anchor.start_block)}
        />
      )}

      {openPassage && (
        <PassagePanel
          passage={openPassage}
          links={openLinks}
          linkTargets={linkTargets}
          publicUrl={publicUrl}
          onCreateLink={async (toId) => {
            await api.createLink(openPassage.id, toId);
            setOpenLinks(await api.getLinks(openPassage.id));
          }}
          onRemoveLink={async (linkId) => {
            await api.deleteLink(linkId);
            setOpenLinks(await api.getLinks(openPassage.id));
          }}
          onAddNote={async (body) => {
            await api.addNote(openPassage.id, body);
            const p = await api.getPassage(openPassage.id);
            setOpenPassage(p); await refreshPassages();
          }}
          onEditNote={async (noteId, body) => {
            await api.updateNote(noteId, body);
            setOpenPassage(await api.getPassage(openPassage.id)); await refreshPassages();
          }}
          onAddTag={async (name) => {
            await api.tagPassage(openPassage.id, name);
            setOpenPassage(await api.getPassage(openPassage.id)); await refreshPassages();
          }}
          onRemoveTag={async (tagId) => {
            await api.untagPassage(openPassage.id, tagId);
            setOpenPassage(await api.getPassage(openPassage.id)); await refreshPassages();
          }}
          onDelete={async () => {
            await api.deletePassage(openPassage.id);
            setOpenPassage(null); await refreshPassages();
          }}
          onDiscuss={onDiscuss && (() => onDiscuss(passageSeed(openPassage, passageText(allBlocks, openPassage))))}
          onClose={() => setOpenPassage(null)}
        />
      )}
    </div>
  );
}
