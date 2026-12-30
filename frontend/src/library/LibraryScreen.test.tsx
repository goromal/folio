import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LibraryScreen } from './LibraryScreen';
import { titleMatches } from './DeleteBookDialog';
import { api, subscribeEvents } from '../api/client';

vi.mock('../api/client', () => ({
  api: {
    listBooks: vi.fn(), deleteBook: vi.fn(), getDeletionImpact: vi.fn(), getLastPosition: vi.fn(),
    listShelves: vi.fn(), createShelf: vi.fn(), renameShelf: vi.fn(),
    deleteShelf: vi.fn(), setBookShelves: vi.fn(),
  },
  subscribeEvents: vi.fn(() => () => {}),
}));

const mocked = (f: unknown) => f as ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  mocked(api.listBooks).mockResolvedValue([
    { id: 1, title: 'Critique', author: 'Immanuel Kant', created_at: '2026-01-01', last_read_at: '2026-03-01', shelf_ids: [10] },
    { id: 2, title: 'Ethics', author: 'Baruch Spinoza', created_at: '2026-02-01', last_read_at: null, shelf_ids: [] },
    { id: 3, title: 'The Apology', author: 'Plato', created_at: '2026-01-15', last_read_at: '2026-04-01', shelf_ids: [10, 11] },
  ]);
  mocked(api.listShelves).mockResolvedValue([
    { id: 10, name: 'Philosophy', book_count: 2 },
    { id: 11, name: 'Ancient', book_count: 1 },
  ]);
  mocked(api.createShelf).mockResolvedValue({ id: 12, name: 'New', book_count: 0 });
  mocked(api.setBookShelves).mockResolvedValue({});
  mocked(api.deleteShelf).mockResolvedValue(undefined);
  mocked(api.renameShelf).mockResolvedValue({});
  (api.deleteBook as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  mocked(api.getDeletionImpact).mockResolvedValue({
    id: 1, title: 'Critique', author: null, passages: 2, highlights: 2, notes: 1, tags: 0,
  });
  (api.getLastPosition as ReturnType<typeof vi.fn>).mockResolvedValue(null);
});
afterEach(() => vi.clearAllMocks());

function renderLib() {
  return render(<MemoryRouter><LibraryScreen /></MemoryRouter>);
}

test('lists books from the API', async () => {
  renderLib();
  expect(await screen.findByText('Critique')).toBeInTheDocument();
  expect(screen.getByText('Ethics')).toBeInTheDocument();
});

test('links each book to its reader route', async () => {
  renderLib();
  const link = await screen.findByRole('link', { name: /Critique/ });
  expect(link).toHaveAttribute('href', '/book/1');
});

async function openDelete(title: string) {
  renderLib();
  await screen.findByText(title);
  await userEvent.click(screen.getByRole('button', { name: `Delete ${title}` }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Delete book' }));
  await dialog.findByText(/2 highlights, 1 note and 0 tags/);
  return dialog;
}

test('delete requires typing the title, then calls api and refreshes', async () => {
  const dialog = await openDelete('Critique');
  const submit = dialog.getByRole('button', { name: 'Delete book' });
  expect(submit).toBeDisabled();
  await userEvent.type(dialog.getByRole('textbox'), 'Critiqu{Enter}');
  expect(submit).toBeDisabled();
  expect(api.deleteBook).not.toHaveBeenCalled();
  await userEvent.type(dialog.getByRole('textbox'), '{Backspace}ue');
  await userEvent.click(submit);
  expect(api.deleteBook).toHaveBeenCalledWith(1, 'Critique');
  await waitFor(() => expect(api.listBooks).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('cancelling the delete dialog deletes nothing', async () => {
  const dialog = await openDelete('Critique');
  await userEvent.type(dialog.getByRole('textbox'), 'Critique');
  await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(api.deleteBook).not.toHaveBeenCalled();
});

test('delete stays blocked when the impact cannot be loaded', async () => {
  mocked(api.getDeletionImpact).mockRejectedValue(new Error('impact boom'));
  renderLib();
  await screen.findByText('Critique');
  await userEvent.click(screen.getByRole('button', { name: 'Delete Critique' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/impact boom/);
  await userEvent.type(screen.getByRole('textbox', { name: /title to confirm/ }), 'Critique');
  expect(screen.getByRole('button', { name: 'Delete book' })).toBeDisabled();
});

test('surfaces an alert when delete fails', async () => {
  mocked(api.deleteBook).mockRejectedValue(new Error('del boom'));
  const dialog = await openDelete('Critique');
  await userEvent.type(dialog.getByRole('textbox'), 'Critique');
  await userEvent.click(dialog.getByRole('button', { name: 'Delete book' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent(/del boom/);
});

test('titleMatches ignores case and untypeable punctuation, not words', () => {
  expect(titleMatches("breakneck: china's quest", 'Breakneck: China\u0092s Quest')).toBe(true);
  expect(titleMatches('Whats Our Problem', 'What’s Our Problem?')).toBe(true);
  expect(titleMatches('Breakneck', 'Breakneck: China\u0092s Quest')).toBe(false);
  expect(titleMatches('', '???')).toBe(false);
  expect(titleMatches('???', '???')).toBe(true);
});

test('shows Continue reading when a last position exists', async () => {
  (api.getLastPosition as ReturnType<typeof vi.fn>).mockResolvedValue({
    book_id: 1, chapter_id: 2, block_id: 3, updated_at: 't',
  });
  renderLib();
  const link = await screen.findByRole('link', { name: /Continue reading/ });
  expect(link).toHaveAttribute('href', '/book/1');
});

test('omits Continue reading when there is no last position', async () => {
  renderLib();
  await screen.findByText('Critique');
  expect(screen.queryByRole('link', { name: /Continue reading/ })).not.toBeInTheDocument();
});

const titles = () => screen.getAllByRole('link')
  .map((a) => a.textContent ?? '')
  .filter((t) => ['Critique', 'Ethics', 'The Apology'].includes(t));

test('defaults to recently-read order', async () => {
  renderLib();
  await screen.findByText('Critique');
  expect(titles()).toEqual(['The Apology', 'Critique', 'Ethics']);
});

test('title sort ignores leading articles; list view shows letter headers', async () => {
  renderLib();
  await screen.findByText('Critique');
  await userEvent.selectOptions(screen.getByRole('combobox'), 'title');
  expect(titles()).toEqual(['The Apology', 'Critique', 'Ethics']);
  expect(screen.queryByRole('heading', { name: 'A' })).not.toBeInTheDocument(); // grid: no sections
  await userEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(screen.getByRole('heading', { name: 'A' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'C' })).toBeInTheDocument();
});

test('author sort files by surname', async () => {
  renderLib();
  await screen.findByText('Critique');
  await userEvent.selectOptions(screen.getByRole('combobox'), 'author');
  expect(titles()).toEqual(['Critique', 'The Apology', 'Ethics']);
});

test('selecting a shelf filters books, and Unshelved shows the rest', async () => {
  renderLib();
  await screen.findByText('Critique');
  const nav = screen.getByRole('navigation', { name: 'Shelves' });
  await userEvent.click(within(nav).getByRole('button', { name: /Ancient/ }));
  expect(titles()).toEqual(['The Apology']);
  await userEvent.click(within(nav).getByRole('button', { name: /Unshelved/ }));
  expect(titles()).toEqual(['Ethics']);
});

test('filter box matches title or author', async () => {
  renderLib();
  await screen.findByText('Critique');
  await userEvent.type(screen.getByRole('searchbox', { name: 'Filter books' }), 'spino');
  expect(titles()).toEqual(['Ethics']);
});

test('view and sort preferences persist across mounts', async () => {
  const { unmount } = renderLib();
  await screen.findByText('Critique');
  await userEvent.click(screen.getByRole('button', { name: 'List' }));
  await userEvent.selectOptions(screen.getByRole('combobox'), 'title');
  unmount();
  renderLib();
  await screen.findByText('Critique');
  expect(screen.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('combobox')).toHaveValue('title');
});

test('creates a shelf and switches to it', async () => {
  renderLib();
  await screen.findByText('Critique');
  await userEvent.click(screen.getByRole('button', { name: '+ New shelf' }));
  await userEvent.type(screen.getByRole('textbox', { name: 'Shelf name' }), 'New{Enter}');
  expect(api.createShelf).toHaveBeenCalledWith('New');
});

test('toggling a shelf in the picker updates the book', async () => {
  renderLib();
  await screen.findByText('Critique');
  await userEvent.click(screen.getByRole('button', { name: 'Shelves for Ethics' }));
  const dlg = screen.getByRole('dialog', { name: 'Shelves for Ethics' });
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Ancient' }));
  expect(api.setBookShelves).toHaveBeenCalledWith(2, [11]);
});

test('deleting a shelf needs confirmation', async () => {
  renderLib();
  await screen.findByText('Critique');
  await userEvent.click(within(screen.getByRole('navigation', { name: 'Shelves' }))
    .getByRole('button', { name: /Ancient/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Delete…' }));
  expect(api.deleteShelf).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Delete shelf' }));
  expect(api.deleteShelf).toHaveBeenCalledWith(11);
});

test('renames the selected shelf', async () => {
  renderLib();
  await screen.findByText('Critique');
  await userEvent.click(within(screen.getByRole('navigation', { name: 'Shelves' }))
    .getByRole('button', { name: /Ancient/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Rename' }));
  const input = screen.getByRole('textbox', { name: 'Rename shelf' });
  await userEvent.clear(input);
  await userEvent.type(input, 'Classics{Enter}');
  expect(api.renameShelf).toHaveBeenCalledWith(11, 'Classics');
});

test('a book added elsewhere appears without reopening the library', async () => {
  render(<MemoryRouter><LibraryScreen /></MemoryRouter>);
  await screen.findByRole('link', { name: 'Ethics' });
  mocked(api.listBooks).mockResolvedValue([
    { id: 9, title: 'Added elsewhere', author: null, created_at: '2026-03-01', last_read_at: null, shelf_ids: [] },
  ]);
  mocked(subscribeEvents).mock.calls.forEach(([cb]) => cb({ type: 'changed' }));
  expect(await screen.findByRole('link', { name: 'Added elsewhere' })).toBeInTheDocument();
});
