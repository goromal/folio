import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ReaderShell } from './ReaderShell';
import { api, subscribeEvents } from '../api/client';
import { ThemeProvider } from '../theme/ThemeProvider';
import type { ReactNode } from 'react';

/** The reader reads its text size from ThemeProvider (a resize re-paginates), so
 * every render site needs the provider around it. */
function inApp(entries: string[]) {
  return (
    <ThemeProvider>
      <MemoryRouter initialEntries={entries}>
        <Routes>
          <Route path="/book/:bookId" element={<ReaderShell />} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>
  );
}

const navigate = vi.fn();
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

vi.mock('../api/client', () => ({
  api: {
    getToc: vi.fn(), getBlocks: vi.fn(), listPassages: vi.fn(),
    createPassage: vi.fn(), addHighlight: vi.fn(), getPassage: vi.fn(),
    getLinks: vi.fn(() => Promise.resolve([])), createLink: vi.fn(), deleteLink: vi.fn(),
    addNote: vi.fn(), updateNote: vi.fn(), tagPassage: vi.fn(), untagPassage: vi.fn(),
    deletePassage: vi.fn(),
    getPosition: vi.fn(() => Promise.resolve(null)),
    getLastPosition: vi.fn(() => Promise.resolve(null)),
    savePosition: vi.fn(() => Promise.resolve()),
    recordReading: vi.fn(() => Promise.resolve()),
    getConfig: vi.fn(() => Promise.resolve({ public_url: null })),
  },
  subscribeEvents: vi.fn(() => () => {}),
}));

const { goToBlock, goToEnd } = vi.hoisted(() => ({ goToBlock: vi.fn(), goToEnd: vi.fn() }));
vi.mock('./Paginator', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return { Paginator: forwardRef(({ children, onPageBlock, onPastEdge }: {
    children?: ReactNode; onPageBlock?: (b: number | null) => void;
    onPastEdge?: (delta: 1 | -1) => void;
  }, ref) => {
    useImperativeHandle(ref, () => ({ goToBlock, goToEnd }));
    return (
    <div>
      <button type="button" onClick={() => onPastEdge?.(1)}>test-past-end</button>
      <button type="button" onClick={() => onPastEdge?.(-1)}>test-past-start</button>
      <button type="button" onClick={() => onPageBlock?.(42)}>test-page-turn</button>
      {children}
    </div>
    );
  }) };
});

beforeEach(() => {
  navigate.mockClear();
  (api.getToc as ReturnType<typeof vi.fn>).mockResolvedValue([
    { id: 1, title: 'Chapter One', order_idx: 0, parent_id: null },
    { id: 2, title: 'Chapter Two', order_idx: 1, parent_id: null },
  ]);
  (api.getBlocks as ReturnType<typeof vi.fn>).mockImplementation((_b: number, ch?: number) =>
    Promise.resolve(
      ch === 2
        ? [{ id: 20, chapter_id: 2, order_idx: 0, type: 'para', text: 'Second chapter.' }]
        : [{ id: 10, chapter_id: 1, order_idx: 0, type: 'para', text: 'First chapter.' }],
    ),
  );
  (api.listPassages as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  (api.getPosition as ReturnType<typeof vi.fn>).mockResolvedValue(null);
});
afterEach(() => vi.clearAllMocks());

function renderReader() {
  return render(inApp(['/book/7']));
}

test('loads TOC, blocks, and passages', async () => {
  renderReader();
  expect(await screen.findByText('Chapter One')).toBeInTheDocument();
  expect(await screen.findByText('First chapter.')).toBeInTheDocument();
  await waitFor(() => expect(api.listPassages).toHaveBeenCalledWith(7));
});

test('records visible reading time on a user page turn', async () => {
  let now = 1000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    renderReader();
    await screen.findByText('First chapter.');
    now += 60_000;
    await userEvent.click(screen.getByRole('button', { name: 'test-page-turn' }));
    await waitFor(() => expect(api.recordReading).toHaveBeenCalledWith(7, 60));
  } finally {
    clock.mockRestore();
  }
});

test('switching chapters loads new blocks', async () => {
  const { container } = renderReader();
  await screen.findByText('First chapter.');
  await userEvent.click(screen.getByRole('button', { name: 'Chapter Two' }));
  await waitFor(() =>
    expect(container.querySelector('[data-block-id="20"]')).toBeInTheDocument(),
  );
});

test('a focus for the current book switches to its chapter', async () => {
  const { container } = renderReader();
  await screen.findByText('First chapter.');
  const cb = (subscribeEvents as ReturnType<typeof vi.fn>).mock.calls[0][0] as (f: unknown) => void;
  act(() => cb({ type: 'focus', version: 1, book_id: 7, chapter_id: 2, block_id: 20 }));
  await waitFor(() =>
    expect(container.querySelector('[data-block-id="20"]')).toBeInTheDocument(),
  );
});

test('a focus for a different book navigates there', async () => {
  renderReader();
  await screen.findByText('First chapter.');
  const cb = (subscribeEvents as ReturnType<typeof vi.fn>).mock.calls[0][0] as (f: unknown) => void;
  act(() => cb({ type: 'focus', version: 2, book_id: 99, chapter_id: 1, block_id: 5 }));
  expect(navigate).toHaveBeenCalledWith('/book/99');
});

test('a replayed cross-book focus does NOT navigate (stale connect frame)', async () => {
  // The stream replays its last focus on every (re)connect. That stale frame
  // must not yank a freshly opened book to the last-focused book — only a live
  // agent goto (no replay flag) navigates cross-book.
  renderReader();
  await screen.findByText('First chapter.');
  const cb = (subscribeEvents as ReturnType<typeof vi.fn>).mock.calls[0][0] as (f: unknown) => void;
  act(() => cb({ type: 'focus', replay: true, version: 5, book_id: 99, chapter_id: 1, block_id: 5 }));
  expect(navigate).not.toHaveBeenCalled();
});

test('the table of contents can be collapsed and reopened', async () => {
  renderReader();
  expect(await screen.findByRole('button', { name: 'Chapter One' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Hide contents' }));
  expect(screen.queryByRole('button', { name: 'Chapter One' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Show contents' }));
  expect(await screen.findByRole('button', { name: 'Chapter One' })).toBeInTheDocument();
});

test('a ?focus deep link loads the target chapter', async () => {
  const { container } = render(inApp(['/book/7?focus=20&ch=2']));
  await waitFor(() => expect(api.getBlocks).toHaveBeenCalledWith(7, 2));
  await waitFor(() =>
    expect(container.querySelector('[data-block-id="20"]')).toBeInTheDocument(),
  );
});

/** Deliver an event to everything subscribed, as the shared stream does. */
function broadcast(e: unknown) {
  (subscribeEvents as ReturnType<typeof vi.fn>).mock.calls.forEach(([cb]) => cb(e));
}

test('a note added elsewhere appears in the open passage panel, keeping a draft', async () => {
  const passage = {
    id: 3, book_id: 7, start_block: 10, start_off: 0, end_block: 10, end_off: 5,
    chapter_id: 1, preview: 'First', link_count: 0, highlights: [], notes: [], tags: [],
  };
  const getPassage = api.getPassage as ReturnType<typeof vi.fn>;
  getPassage.mockResolvedValue(passage);
  (api.listPassages as ReturnType<typeof vi.fn>).mockResolvedValue([passage]);
  const { container } = renderReader();
  await screen.findByText('First chapter.');
  const text = container.querySelector('[data-block-id="10"]')!;
  const at = document.createRange();
  at.setStart(document.createTreeWalker(text, NodeFilter.SHOW_TEXT).nextNode()!, 2);
  Object.assign(document, { caretRangeFromPoint: () => at });
  try {
    await waitFor(async () => {
      await userEvent.click(text);
      expect(screen.getByLabelText('New note')).toBeInTheDocument();
    });
    await userEvent.type(screen.getByLabelText('New note'), 'my draft');
    getPassage.mockResolvedValue({ ...passage, notes: [{ id: 1, body: 'From the agent' }] });
    act(() => broadcast({ type: 'changed' }));
    expect(await screen.findByText('From the agent')).toBeInTheDocument();
    expect(screen.getByLabelText('New note')).toHaveValue('my draft');
    getPassage.mockRejectedValue(new Error('404 passage not found'));
    act(() => broadcast({ type: 'changed' }));
    await waitFor(() => expect(screen.queryByLabelText('New note')).not.toBeInTheDocument());
  } finally {
    delete (document as unknown as { caretRangeFromPoint?: unknown }).caretRangeFromPoint;
  }
});

test('a changed event refetches passages (live sync)', async () => {
  renderReader();
  await screen.findByText('First chapter.');
  const before = (api.listPassages as ReturnType<typeof vi.fn>).mock.calls.length;
  act(() => broadcast({ type: 'changed' }));
  await waitFor(() =>
    expect((api.listPassages as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before),
  );
});

test('restores the saved chapter + block on open (no ?focus)', async () => {
  (api.getPosition as ReturnType<typeof vi.fn>).mockResolvedValue({
    book_id: 7, chapter_id: 2, block_id: 20, updated_at: 't',
  });
  const { container } = renderReader();
  await waitFor(() => expect(api.getBlocks).toHaveBeenCalledWith(7, 2));
  await waitFor(() =>
    expect(container.querySelector('[data-block-id="20"]')).toBeInTheDocument());
});

test('?focus wins over a saved position', async () => {
  (api.getPosition as ReturnType<typeof vi.fn>).mockResolvedValue({
    book_id: 7, chapter_id: 1, block_id: 10, updated_at: 't',
  });
  render(inApp(['/book/7?focus=20&ch=2']));
  await waitFor(() => expect(api.getBlocks).toHaveBeenCalledWith(7, 2));
});

test('saves position (debounced) on page turn after restore', async () => {
  (api.getPosition as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  renderReader();
  await screen.findByText('First chapter.');
  await userEvent.click(screen.getByRole('button', { name: 'test-page-turn' }));
  await waitFor(
    () => expect(api.savePosition).toHaveBeenCalledWith(7, { chapter_id: 1, block_id: 42 }),
    { timeout: 1500 },
  );
});

test('paging past the end opens the next chapter, and back opens the previous at its end', async () => {
  renderReader();
  await screen.findByText('First chapter.');
  await userEvent.click(screen.getByText('test-past-start')); // no chapter before the first
  expect(screen.getByText('First chapter.')).toBeInTheDocument();
  await userEvent.click(screen.getByText('test-past-end'));
  await screen.findByText('Second chapter.');
  expect(goToEnd).not.toHaveBeenCalled();
  await waitFor(
    () => expect(api.savePosition).toHaveBeenCalledWith(7, { chapter_id: 2, block_id: 20 }),
    { timeout: 1500 },
  );
  await userEvent.click(screen.getByText('test-past-end')); // no chapter after the last
  await userEvent.click(screen.getByText('test-past-start'));
  await screen.findByText('First chapter.');
  expect(goToEnd).toHaveBeenCalledTimes(1);
});

test('a focus in another chapter jumps only once that chapter is on screen', async () => {
  renderReader();
  await screen.findByText('First chapter.');
  const cb = (subscribeEvents as ReturnType<typeof vi.fn>).mock.calls[0][0] as (f: unknown) => void;
  const onScreen: boolean[] = [];
  goToBlock.mockImplementation(() => onScreen.push(!!document.querySelector('[data-block-id="20"]')));
  act(() => cb({ type: 'focus', version: 1, book_id: 7, chapter_id: 2, block_id: 20 }));
  await screen.findByText('Second chapter.');
  expect(onScreen).toEqual([true]);
});

test('selecting a chapter from the TOC saves its first block', async () => {
  (api.getPosition as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  renderReader();
  await screen.findByText('First chapter.'); // initial chapter loaded, restore settled
  await userEvent.click(screen.getByRole('button', { name: 'Chapter Two' }));
  await waitFor(
    () => expect(api.savePosition).toHaveBeenCalledWith(7, { chapter_id: 2, block_id: 20 }),
    { timeout: 1500 },
  );
});

test('an agent/MCP focus (or note deep-link) saves the focused block', async () => {
  (api.getPosition as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  renderReader();
  await screen.findByText('First chapter.'); // restore settled
  const cb = (subscribeEvents as ReturnType<typeof vi.fn>).mock.calls[0][0] as (f: unknown) => void;
  act(() => cb({ type: 'focus', version: 1, book_id: 7, chapter_id: 2, block_id: 20 }));
  await waitFor(
    () => expect(api.savePosition).toHaveBeenCalledWith(7, { chapter_id: 2, block_id: 20 }),
    { timeout: 1500 },
  );
});

test('saves work when the first chapter is empty (titlepage) — gate still opens', async () => {
  (api.getPosition as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  (api.getToc as ReturnType<typeof vi.fn>).mockResolvedValue([
    { id: 88, title: 'titlepage', order_idx: 0, parent_id: null },
    { id: 2, title: 'Chapter Two', order_idx: 1, parent_id: null },
  ]);
  (api.getBlocks as ReturnType<typeof vi.fn>).mockImplementation((_b: number, ch?: number) =>
    Promise.resolve(
      ch === 2
        ? [{ id: 20, chapter_id: 2, order_idx: 0, type: 'para', text: 'Second chapter.' }]
        : [], // empty titlepage (and the whole-book preview fetch)
    ),
  );
  renderReader();
  await screen.findByRole('button', { name: 'titlepage' });
  await userEvent.click(screen.getByRole('button', { name: 'Chapter Two' }));
  await waitFor(
    () => expect(api.savePosition).toHaveBeenCalledWith(7, { chapter_id: 2, block_id: 20 }),
    { timeout: 1500 },
  );
});

const linked = {
  id: 3, book_id: 7, start_block: 20, start_off: 0, end_block: 20, end_off: 6,
  chapter_id: 2, preview: 'Second', link_count: 0, highlights: [], tags: [],
  notes: [{ id: 1, body: 'My linked note' }],
};

test('an outside link opens the passage and its notes, and keeps the saved place until a page turn', async () => {
  (api.getPassage as ReturnType<typeof vi.fn>).mockResolvedValue(linked);
  render(inApp(['/book/7?focus=20&ch=2&visit=1&passage=3']));
  await screen.findByText('Second chapter.');
  expect(await screen.findByText('My linked note')).toBeInTheDocument();
  expect(goToBlock).toHaveBeenCalledWith(20);
  await act(() => new Promise((r) => setTimeout(r, 700))); // past the save delay
  expect(api.savePosition).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText('test-page-turn'));
  await waitFor(
    () => expect(api.savePosition).toHaveBeenCalledWith(7, { chapter_id: 2, block_id: 42 }),
    { timeout: 1500 },
  );
});

test('a replayed agent goto does not pull the reader off a linked passage', async () => {
  render(inApp(['/book/7?focus=20&ch=2&visit=1']));
  act(() => broadcast({ type: 'focus', version: 4, book_id: 7, chapter_id: 1, block_id: 10, replay: true }));
  await screen.findByText('Second chapter.');
  expect(goToBlock).not.toHaveBeenCalledWith(10);
  // A live one still does.
  act(() => broadcast({ type: 'focus', version: 5, book_id: 7, chapter_id: 1, block_id: 10 }));
  await waitFor(() => expect(goToBlock).toHaveBeenCalledWith(10));
});
