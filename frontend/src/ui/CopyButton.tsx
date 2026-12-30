import { useEffect, useState, type ReactNode } from 'react';
import { copyText } from '../links';

/** Copies `text`, and says for a moment whether it worked. */
export function CopyButton({ text, children, done = 'Copied', failed = 'Copy failed', ...rest }: {
  text: string;
  children: ReactNode;
  done?: string;
  failed?: string;
  className?: string;
  title?: string;
  'aria-label'?: string;
}) {
  const [result, setResult] = useState<boolean | null>(null);
  useEffect(() => {
    if (result == null) return;
    const t = setTimeout(() => setResult(null), 1500);
    return () => clearTimeout(t);
  }, [result]);
  return (
    <button type="button" {...rest} onClick={() => void copyText(text).then(setResult)}>
      <span role="status">{result == null ? children : result ? done : failed}</span>
    </button>
  );
}
