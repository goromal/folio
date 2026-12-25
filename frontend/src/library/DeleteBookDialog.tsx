import { useEffect, useState } from 'react';
import { api, type Book, type DeletionImpact } from '../api/client';
import styles from './LibraryScreen.module.css';

function words(s: string) {
  return s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
}

export function titleMatches(typed: string, title: string) {
  const want = words(title);
  return want ? words(typed) === want : typed.trim() === title.trim();
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export function DeleteBookDialog({ book, onCancel, onDeleted }: {
  book: Book;
  onCancel: () => void;
  onDeleted: () => void;
}) {
  const [impact, setImpact] = useState<DeletionImpact | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.getDeletionImpact(book.id)
      .then((i) => { if (live) setImpact(i); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [book.id]);

  const ready = impact != null && !busy && titleMatches(typed, impact.title);

  async function submit() {
    if (!ready || !impact) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteBook(book.id, impact.title);
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className={styles.backdrop} onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Delete book"
        className={styles.dialog}
        onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        <h2>Delete this book?</h2>
        <p className={styles.dialogTitle}>{book.title}</p>
        <p>
          {impact
            ? `This permanently deletes the book with its ${plural(impact.highlights, 'highlight')}, ${
              plural(impact.notes, 'note')} and ${plural(impact.tags, 'tag')}. It can’t be undone.`
            : 'Checking what would be deleted…'}
        </p>
        <label>
          Type the book’s title to confirm
          <input
            autoFocus
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <div className={styles.dialogButtons}>
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="submit" className={styles.dangerFill} disabled={!ready}>
            {busy ? 'Deleting…' : 'Delete book'}
          </button>
        </div>
      </form>
    </div>
  );
}
