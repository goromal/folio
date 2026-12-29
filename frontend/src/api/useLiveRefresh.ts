import { useEffect, useRef } from 'react';
import { subscribeEvents } from './client';

/** Run `refresh` when stored data may have changed: an edit here, by an agent or on
 * another device, or a reconnect. Bursts of edits run it once. */
export function useLiveRefresh(refresh: () => void) {
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; });
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeEvents((e) => {
      if (e.type !== 'changed') return;
      clearTimeout(t);
      t = setTimeout(() => latest.current(), 300);
    });
    return () => { clearTimeout(t); off(); };
  }, []);
}
