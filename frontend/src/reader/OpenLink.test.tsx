import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { OpenLink } from './OpenLink';
import { api } from '../api/client';

vi.mock('../api/client', () => ({
  api: { getPassage: vi.fn(), getBlockPlace: vi.fn(), getConfig: vi.fn() },
}));
const getPassage = api.getPassage as ReturnType<typeof vi.fn>;
const getBlockPlace = api.getBlockPlace as ReturnType<typeof vi.fn>;

beforeEach(() => {
  (api.getConfig as ReturnType<typeof vi.fn>).mockResolvedValue({ public_url: 'https://hub/folio/' });
});
afterEach(() => vi.clearAllMocks());

function Where() {
  const l = useLocation();
  return <p>{l.pathname + l.search}</p>;
}
function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/passage/:id" element={<OpenLink kind="passage" />} />
        <Route path="/block/:id" element={<OpenLink kind="block" />} />
        <Route path="/book/:id" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

test('a passage link goes to its book, chapter and start', async () => {
  getPassage.mockResolvedValue({ id: 3, book_id: 7, start_block: 20, chapter_id: 2 });
  open('/passage/3');
  expect(await screen.findByText('/book/7?focus=20&visit=1&ch=2&passage=3')).toBeInTheDocument();
});

test('a block link goes to the block', async () => {
  getBlockPlace.mockResolvedValue({ id: 20, book_id: 7, chapter_id: 2 });
  open('/block/20');
  expect(await screen.findByText('/book/7?focus=20&visit=1&ch=2')).toBeInTheDocument();
});

test('a dead link says so, and offers the hub', async () => {
  getPassage.mockRejectedValue(new Error('404 passage not found'));
  open('/passage/3');
  expect(await screen.findByText('Passage not found')).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: 'Look on hub' }))
    .toHaveAttribute('href', 'https://hub/folio/#/passage/3');
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
});

test('a malformed link is not found, without asking the backend', async () => {
  open('/passage/abc');
  expect(await screen.findByText('Passage not found')).toBeInTheDocument();
  expect(getPassage).not.toHaveBeenCalled();
});

test('an unreachable backend can be retried', async () => {
  getPassage.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  getPassage.mockResolvedValue({ id: 3, book_id: 7, start_block: 20, chapter_id: 2 });
  open('/passage/3');
  await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/^\/book\/7/)).toBeInTheDocument();
});
