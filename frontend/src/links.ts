import { useEffect, useState } from 'react';
import { api } from './api/client';

/** Links into folio: `#/passage/<id>` or `#/block/<id>` after a folio address, or the
 * same as `folio://passage/<id>`, which the desktop app handles. */
export type LinkKind = 'passage' | 'block';

/** The address to put in links. Until the backend says (or if it has none), this one. */
export function usePublicUrl(): string {
  const [url, setUrl] = useState(`${window.location.origin}/folio/`);
  useEffect(() => {
    let cancelled = false;
    api.getConfig().then((c) => {
      if (!cancelled && c.public_url) setUrl(c.public_url);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  return url;
}

export const webLink = (base: string, kind: LinkKind, id: number) => `${base}#/${kind}/${id}`;
export const appLink = (kind: LinkKind, id: number) => `folio://${kind}/${id}`;

const FOLIO_LINK = /^(?:folio:\/\/|https?:\/\/[^/]+\/folio\/?#\/)((?:passage|block)\/\d+)\/?$/;

/** The in-app address of a link into folio, or null for any other link.
 * Any host counts: every machine's folio is a copy of the same library. */
export function inAppHref(href: string): string | null {
  const m = FOLIO_LINK.exec(href);
  return m && `#/${m[1]}`;
}

/** Copy text; false if the browser refused. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* not allowed, or not a secure page: try the old way */ }
  const el = document.createElement('textarea');
  el.value = text;
  el.style.position = 'fixed';
  el.style.opacity = '0';
  document.body.appendChild(el);
  el.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    el.remove();
  }
}
