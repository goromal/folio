import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { FormattingButton } from './FormattingButton';
import { api, type Book } from '../api/client';

vi.mock('../api/client', () => ({ api: { refreshFormatting: vi.fn() } }));

test('sends the chosen EPUB for that book, and reports a mismatch', async () => {
  const refresh = api.refreshFormatting as ReturnType<typeof vi.fn>;
  const onDone = vi.fn();
  const onError = vi.fn();
  const book = { id: 4, title: 'Quit' } as Book;
  render(<FormattingButton book={book} onDone={onDone} onError={onError} />);
  const file = new File(['x'], 'quit.epub');
  refresh.mockResolvedValueOnce(book);
  await userEvent.upload(screen.getByLabelText('EPUB for Quit'), file);
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(refresh).toHaveBeenCalledWith(4, file);
  refresh.mockRejectedValueOnce(new Error('422 only 3% of this book'));
  await userEvent.upload(screen.getByLabelText('EPUB for Quit'), file);
  await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining('only 3%')));
});
