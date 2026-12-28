import { useState, type DragEvent } from 'react';
import { api } from '../api/client';

export function UploadDropzone({ onUploaded }: { onUploaded: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [refreshed, setRefreshed] = useState<string[]>([]);

  // One at a time: each is a large write to the same database.
  async function upload(files: File[]) {
    if (files.length === 0) return;
    setErrors([]);
    setRefreshed([]);
    for (const [i, file] of files.entries()) {
      setBusy(files.length > 1 ? `Uploading ${i + 1} of ${files.length}…` : 'Uploading…');
      try {
        const book = await api.uploadBook(file);
        if (book.created === false) setRefreshed((r) => [...r, book.title]);
        onUploaded();
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        setErrors((r) => [...r, files.length > 1 ? `${file.name}: ${why}` : why]);
      }
    }
    setBusy(null);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    if (!busy) void upload([...e.dataTransfer.files]);
  }

  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
      style={{
        border: '2px dashed var(--border)',
        borderRadius: 8,
        padding: '1.5rem',
        textAlign: 'center',
        color: 'var(--muted)',
      }}
    >
      <label>
        {busy ?? 'Drop EPUBs here, or '}
        {!busy && <span style={{ color: 'var(--accent)', cursor: 'pointer' }}>choose files</span>}
        <input
          type="file"
          multiple
          accept=".epub,application/epub+zip"
          aria-label="Upload EPUB"
          style={{ display: 'none' }}
          disabled={busy != null}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = ''; // allow re-selecting the same filename (e.g. after a failed upload)
            void upload(files);
          }}
        />
      </label>
      {refreshed.length > 0 && (
        <p role="status">
          Already in your library, so only the formatting was updated: {refreshed.join(', ')}.
          Highlights and notes are unchanged.
        </p>
      )}
      {errors.map((e) => <p key={e} role="alert" style={{ color: 'crimson' }}>{e}</p>)}
    </div>
  );
}
