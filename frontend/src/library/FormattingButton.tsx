import { useRef, useState } from 'react';
import { api, type Book } from '../api/client';
import styles from './LibraryScreen.module.css';

/** For a book stored without its formatting: supply its EPUB to add headings, italics and
 * so on in place. Highlights, notes and the reading position are unaffected. */
export function FormattingButton({ book, onDone, onError }: {
  book: Book;
  onDone: () => void;
  onError: (msg: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function apply(file: File) {
    setBusy(true);
    try {
      await api.refreshFormatting(book.id, file);
      onDone();
    } catch (e) {
      onError(`Could not format “${book.title}”: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={`${styles.iconBtn} ${styles.formatBtn}`}
        aria-label={`Add formatting to ${book.title}`}
        title="Add formatting from this book’s EPUB… (keeps highlights and notes)"
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        {busy ? '…' : 'Aa'}
      </button>
      <input
        ref={input}
        type="file"
        accept=".epub,application/epub+zip"
        aria-label={`EPUB for ${book.title}`}
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ''; // allow choosing the same file again
          if (file) void apply(file);
        }}
      />
    </>
  );
}
