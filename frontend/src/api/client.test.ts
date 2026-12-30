import { afterEach, expect, test, vi } from 'vitest';
import { agentApi, api } from './client';

afterEach(() => vi.restoreAllMocks());

function mockFetch(status: number, body: unknown) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

test('listBooks GETs /books', async () => {
  const f = mockFetch(200, [{ id: 1, title: 'A', author: null }]);
  const books = await api.listBooks();
  expect(f).toHaveBeenCalledWith('/folio/api/books', undefined);
  expect(books[0].title).toBe('A');
});

test('deleteBook DELETEs with the confirmed title and resolves undefined on 204', async () => {
  const f = mockFetch(204, undefined);
  const res = await api.deleteBook(3, 'Q&A: 100%');
  expect(f).toHaveBeenCalledWith('/folio/api/books/3?confirm_title=Q%26A%3A%20100%25', { method: 'DELETE' });
  expect(res).toBeUndefined();
});

test('getBlocks passes chapter_id when given', async () => {
  const f = mockFetch(200, []);
  await api.getBlocks(2, 5);
  expect(f).toHaveBeenCalledWith('/folio/api/books/2/blocks?chapter_id=5', undefined);
});

test('uploadBook POSTs multipart FormData', async () => {
  const f = mockFetch(201, { id: 1, title: 'A', author: null });
  await api.uploadBook(new File(['x'], 'a.epub'));
  const [url, init] = f.mock.calls[0];
  expect(url).toBe('/folio/api/books');
  expect((init as RequestInit).method).toBe('POST');
  expect((init as RequestInit).body).toBeInstanceOf(FormData);
});

test('non-OK throws', async () => {
  mockFetch(500, { detail: 'boom' });
  await expect(api.listBooks()).rejects.toThrow();
});

test('createPassage POSTs anchor JSON to /passages', async () => {
  const f = mockFetch(201, { id: 5, book_id: 7, start_block: 1, start_off: 0, end_block: 1, end_off: 3 });
  await api.createPassage({ book_id: 7, start_block: 1, start_off: 0, end_block: 1, end_off: 3 });
  const [url, init] = f.mock.calls[0];
  expect(url).toBe('/folio/api/passages');
  expect((init as RequestInit).method).toBe('POST');
  expect((init as RequestInit).headers).toMatchObject({ 'content-type': 'application/json' });
  expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({ book_id: 7, start_block: 1 });
});

test('listPassages GETs the book passages', async () => {
  const f = mockFetch(200, []);
  await api.listPassages(7);
  expect(f).toHaveBeenCalledWith('/folio/api/books/7/passages', undefined);
});

test('addHighlight POSTs color', async () => {
  const f = mockFetch(201, { id: 3 });
  await api.addHighlight(5, 'green');
  const [url, init] = f.mock.calls[0];
  expect(url).toBe('/folio/api/passages/5/highlights');
  expect(JSON.parse((init as RequestInit).body as string)).toEqual({ color: 'green' });
});

test('addNote POSTs body + passage_id to /notes', async () => {
  const f = mockFetch(201, { id: 9 });
  await api.addNote(5, 'a note');
  const [url, init] = f.mock.calls[0];
  expect(url).toBe('/folio/api/notes');
  expect(JSON.parse((init as RequestInit).body as string)).toEqual({ passage_id: 5, body: 'a note' });
});

test('tagPassage POSTs the tag name', async () => {
  const f = mockFetch(201, { tag_id: 2 });
  await api.tagPassage(5, 'kant');
  const [url, init] = f.mock.calls[0];
  expect(url).toBe('/folio/api/passages/5/tags');
  expect(JSON.parse((init as RequestInit).body as string)).toEqual({ name: 'kant' });
});

test('untagPassage DELETEs the junction row', async () => {
  const f = mockFetch(204, undefined);
  await api.untagPassage(5, 2);
  expect(f).toHaveBeenCalledWith('/folio/api/passages/5/tags/2', { method: 'DELETE' });
});

test('deletePassage DELETEs', async () => {
  const f = mockFetch(204, undefined);
  await api.deletePassage(5);
  expect(f).toHaveBeenCalledWith('/folio/api/passages/5', { method: 'DELETE' });
});

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  onmessage: ((e: { data: string }) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  close() {
    this.closed = true;
  }
}

test('getLinks GETs a passage links', async () => {
  const f = mockFetch(200, []);
  await api.getLinks(5);
  expect(f).toHaveBeenCalledWith('/folio/api/passages/5/links', undefined);
});

test('createLink POSTs to_passage + note', async () => {
  const f = mockFetch(201, { id: 1 });
  await api.createLink(5, 8, 'see also');
  const [url, init] = f.mock.calls[0];
  expect(url).toBe('/folio/api/passages/5/links');
  expect(JSON.parse((init as RequestInit).body as string)).toEqual({ to_passage: 8, note: 'see also' });
});

test('deleteLink DELETEs', async () => {
  const f = mockFetch(204, undefined);
  await api.deleteLink(3);
  expect(f).toHaveBeenCalledWith('/folio/api/links/3', { method: 'DELETE' });
});

test('listBookSummaries GETs book summaries', async () => {
  const f = mockFetch(200, []);
  await api.listBookSummaries(7);
  expect(f).toHaveBeenCalledWith('/folio/api/books/7/summaries', undefined);
});

test('createSummary POSTs scope + scope_id + body', async () => {
  const f = mockFetch(201, { id: 1 });
  await api.createSummary('book', 7, 'the gist');
  const [url, init] = f.mock.calls[0];
  expect(url).toBe('/folio/api/summaries');
  expect(JSON.parse((init as RequestInit).body as string)).toEqual({ scope: 'book', scope_id: 7, body: 'the gist' });
});

test('deleteSummary DELETEs', async () => {
  const f = mockFetch(204, undefined);
  await api.deleteSummary(9);
  expect(f).toHaveBeenCalledWith('/folio/api/summaries/9', { method: 'DELETE' });
});

test('getPosition GETs the book position', async () => {
  const f = mockFetch(200, { book_id: 1, chapter_id: 2, block_id: 3, updated_at: 't' });
  const p = await api.getPosition(1);
  expect(f).toHaveBeenCalledWith('/folio/api/books/1/position', undefined);
  expect(p?.block_id).toBe(3);
});

test('getLastPosition GETs /position and can resolve null', async () => {
  const f = mockFetch(200, null);
  const p = await api.getLastPosition();
  expect(f).toHaveBeenCalledWith('/folio/api/position', undefined);
  expect(p).toBeNull();
});

test('savePosition PUTs the position body', async () => {
  const f = mockFetch(200, { book_id: 1, chapter_id: 2, block_id: 3, updated_at: 't' });
  const r = await api.savePosition(1, { chapter_id: 2, block_id: 3 });
  const [url, init] = f.mock.calls[0];
  expect(url).toBe('/folio/api/books/1/position');
  expect((init as RequestInit).method).toBe('PUT');
  expect(JSON.parse((init as RequestInit).body as string)).toEqual({ chapter_id: 2, block_id: 3 });
  expect(r.block_id).toBe(3);
});

test('authCheck maps 204/401 to boolean', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ status: 204 })
    .mockResolvedValueOnce({ status: 401 });
  vi.stubGlobal('fetch', fetchMock);
  expect(await agentApi.authCheck()).toBe(true);
  expect(await agentApi.authCheck()).toBe(false);
  vi.unstubAllGlobals();
});

test('spawn sends csrf header and agent body', async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true, status: 200, json: async () => ({ name: 'folio-agent--claude--0123abcd' }),
  });
  vi.stubGlobal('fetch', fetchMock);
  const res = await agentApi.spawn('claude', 'CSRF');
  expect(res.name).toContain('folio-agent--claude');
  const [, init] = fetchMock.mock.calls[0];
  expect(init.method).toBe('POST');
  expect(init.headers['x-csrf-token']).toBe('CSRF');
  expect(JSON.parse(init.body)).toEqual({ agent: 'claude' });
  vi.unstubAllGlobals();
});

test('send posts composer text with the csrf header', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal('fetch', fetchMock);
  await expect(agentApi.send('folio-agent--claude--0123abcd', 'hi', 'CSRF')).resolves.toBeUndefined();
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toContain('/agent/sessions/folio-agent--claude--0123abcd/send');
  expect(init.method).toBe('POST');
  expect(init.headers['x-csrf-token']).toBe('CSRF');
  expect(JSON.parse(init.body)).toEqual({ text: 'hi' });
  vi.unstubAllGlobals();
});

test('send rejects on a failed post', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, statusText: 'err' }));
  await expect(agentApi.send('folio-agent--claude--0123abcd', 'hi', 'CSRF')).rejects.toThrow('500');
  vi.unstubAllGlobals();
});

test('subscribeEvents delivers parsed events and unsubscribes', async () => {
  const { subscribeEvents } = await import('./client');
  (globalThis as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
  FakeEventSource.instances = [];
  const seen: Array<{ type: string; block_id?: number }> = [];
  const off = subscribeEvents((e) => seen.push(e as { type: string; block_id?: number }));
  const es = FakeEventSource.instances[0];
  expect(es.url).toContain('/view/stream');
  es.onmessage!({ data: JSON.stringify({ type: 'focus', version: 1, book_id: 7, chapter_id: 2, block_id: 10 }) });
  es.onmessage!({ data: JSON.stringify({ type: 'changed' }) });
  es.onmessage!({ data: ': keep-alive' });
  expect(seen).toHaveLength(2);
  expect(seen[0].block_id).toBe(10);
  expect(seen[1].type).toBe('changed');
  off();
  expect(es.closed).toBe(true);
  delete (globalThis as unknown as { EventSource?: unknown }).EventSource;
});

test('subscribers share one stream, and a reconnect counts as a change', async () => {
  const { subscribeEvents } = await import('./client');
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.useFakeTimers();
  FakeEventSource.instances = [];
  const seen: string[] = [];
  const offA = subscribeEvents((e) => seen.push(`a:${e.type}`));
  const offB = subscribeEvents((e) => seen.push(`b:${e.type}`));
  const [first] = FakeEventSource.instances;
  expect(FakeEventSource.instances).toHaveLength(1);
  first.onopen!();
  expect(seen).toEqual([]);
  const focus = { type: 'focus', version: 4, book_id: 1, chapter_id: 1, block_id: 1 };
  first.onmessage!({ data: JSON.stringify(focus) });
  expect(seen).toEqual(['a:focus', 'b:focus']);
  seen.length = 0;

  document.dispatchEvent(new Event('visibilitychange')); // back in the foreground
  expect(first.closed).toBe(true);
  const second = FakeEventSource.instances[1];
  second.onopen!();
  second.onmessage!({ data: JSON.stringify({ ...focus, replay: true }) });
  expect(seen).toEqual(['a:changed', 'b:changed']); // the replayed focus is old news

  second.readyState = 2; // gave up, e.g. a 502 during a restart
  second.onerror!();
  vi.advanceTimersByTime(5000);
  expect(FakeEventSource.instances).toHaveLength(3);
  offA();
  expect(FakeEventSource.instances[2].closed).toBe(false);
  offB();
  expect(FakeEventSource.instances[2].closed).toBe(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
