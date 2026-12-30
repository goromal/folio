import { useEffect, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { usePublicUrl, webLink, type LinkKind } from '../links';
import styles from './OpenLink.module.css';

/** Opens a link that names only a passage or block: finds its book and goes there. */
export function OpenLink({ kind }: { kind: LinkKind }) {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const base = usePublicUrl();
  const [problem, setProblem] = useState<'missing' | 'error' | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setProblem(null);
    if (!Number.isInteger(id)) {
      setProblem('missing');
      return;
    }
    void (async () => {
      try {
        const at = kind === 'passage'
          ? await api.getPassage(id).then((p) => ({ ...p, block: p.start_block }))
          : await api.getBlockPlace(id).then((b) => ({ ...b, block: b.id }));
        if (cancelled) return;
        const q = new URLSearchParams({ focus: String(at.block), visit: '1' });
        if (at.chapter_id != null) q.set('ch', String(at.chapter_id));
        if (kind === 'passage') q.set('passage', String(id));
        navigate(`/book/${at.book_id}?${q}`, { replace: true });
      } catch (e) {
        if (cancelled) return;
        setProblem(e instanceof Error && e.message.startsWith('404') ? 'missing' : 'error');
      }
    })();
    return () => { cancelled = true; };
  }, [kind, id, navigate, attempt]);

  if (!problem) return <p className={styles.message}>Opening…</p>;
  // This machine's copy of the library may be behind the one links point to.
  const elsewhere = Number.isInteger(id) && !base.startsWith(`${window.location.origin}/`);
  return (
    <div role="alert" className={styles.message}>
      <h1 className={styles.title}>
        {problem === 'missing' ? 'Passage not found' : 'Couldn’t open this passage'}
      </h1>
      <p>
        {problem === 'missing'
          ? 'It was deleted, or it isn’t in this copy of the library yet.'
          : 'folio didn’t answer.'}
      </p>
      <p className={styles.actions}>
        {problem === 'error' && (
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        )}
        {elsewhere && (
          <a href={webLink(base, kind, id)} target="_blank" rel="noopener noreferrer">
            Look on {new URL(base).hostname}
          </a>
        )}
        <RouterLink to="/">Go to the library</RouterLink>
      </p>
    </div>
  );
}
