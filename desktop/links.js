// Links into folio, as the desktop app receives them: folio://passage/<id> or
// folio://block/<id>, or the same page on the hub's site.
const LINK = /^(passage|block)\/(\d+)\/?$/;
const SCHEME = 'folio://';

// {kind, id} for a link into folio, else null. Anything can hand us a URL, so only these
// exact shapes get through.
function parseLink(url, publicUrl) {
  if (typeof url !== 'string') return null;
  let rest;
  if (url.startsWith(SCHEME)) rest = url.slice(SCHEME.length);
  else if (publicUrl && url.startsWith(`${publicUrl}#/`)) rest = url.slice(publicUrl.length + 2);
  else return null;
  const m = LINK.exec(rest);
  return m && { kind: m[1], id: m[2] };
}

const hash = (link) => `#/${link.kind}/${link.id}`;

// Whether the folio on this machine is up and has what the link names.
async function isLocal(link, url, fetchFn = fetch) {
  const path = link.kind === 'passage' ? 'passages' : 'blocks';
  try {
    const res = await fetchFn(`${url}/api/${path}/${link.id}`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

module.exports = { SCHEME, parseLink, hash, isLocal };
