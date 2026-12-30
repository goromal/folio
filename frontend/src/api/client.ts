import type { components } from './schema';

export type Book = components['schemas']['BookOut'];
export type Shelf = components['schemas']['ShelfOut'];
export type Chapter = components['schemas']['ChapterOut'] & { first_block_id: number | null };
export type Upload = components['schemas']['UploadOut'];
export type Block = components['schemas']['BlockOut'];
export type Passage = components['schemas']['PassageOut'];
export interface Highlight { id: number; color: string }
export interface Note { id: number; body: string; created_at: string; updated_at: string }
export interface Tag { id: number; name: string }
// The backend's passage-with-annotations endpoints have no response_model, so
// this shape is authored here to match app.py's assembled dict.
export interface PassageDetail extends Passage {
  highlights: Highlight[];
  notes: Note[];
  tags: Tag[];
  preview: string;
  chapter_id: number | null;
  link_count: number;
}

export interface Link {
  id: number;
  from_passage: number;
  to_passage: number;
  note: string | null;
}

export interface Summary {
  id: number;
  scope: string;
  scope_id: number;
  body: string;
  generated_by: string;
  created_at: string;
}

export interface Position {
  book_id: number;
  chapter_id: number | null;
  block_id: number | null;
  updated_at: string;
}

export interface DeletionImpact {
  id: number;
  title: string;
  author: string | null;
  passages: number;
  highlights: number;
  notes: number;
  tags: number;
}

export interface LeaseState {
  role: 'hub' | 'spoke';
  held: boolean;
  holder: string | null;
  hubHolder?: string | null;
  hubError?: string;
}

export interface PassageAnchorInput {
  book_id: number;
  start_block: number;
  start_off: number;
  end_block: number;
  end_off: number;
}

// The backend answers here as well as at its root, so that the whole app stays under
// /folio/ on a site it shares with other apps.
export const BASE = '/folio/api';

// Dispatched on window when the backend rejects a write with 423 (read-only:
// this machine doesn't hold the lease). LeaseBanner listens to refresh its state.
export const LOCKED_EVENT = 'folio:locked';

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, init);
  if (res.status === 423) {
    window.dispatchEvent(new CustomEvent(LOCKED_EVENT));
    throw new Error('read-only: acquire the lease to edit');
  }
  if (!res.ok) {
    let why = res.statusText;
    try {
      const { detail } = (await res.json()) as { detail?: unknown };
      if (typeof detail === 'string') why = detail;
    } catch { /* not a JSON error body */ }
    throw new Error(`${res.status} ${why}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function jsonInit(method: string, data: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) };
}

export const api = {
  getConfig: () => req<components['schemas']['ConfigOut']>('/config'),
  /** Which book and chapter a block is in. */
  getBlockPlace: (id: number) => req<components['schemas']['BlockPlaceOut']>(`/blocks/${id}`),
  listBooks: () => req<Book[]>('/books'),
  uploadBook: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return req<Upload>('/books', { method: 'POST', body: fd });
  },
  /** Apply an EPUB's formatting to a book already in the library; annotations stay. */
  refreshFormatting: (id: number, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return req<Book>(`/books/${id}/formatting`, { method: 'POST', body: fd });
  },
  getDeletionImpact: (id: number) => req<DeletionImpact>(`/books/${id}/deletion-impact`),
  deleteBook: (id: number, confirmTitle: string) =>
    req<void>(`/books/${id}?confirm_title=${encodeURIComponent(confirmTitle)}`, { method: 'DELETE' }),
  listShelves: () => req<Shelf[]>('/shelves'),
  createShelf: (name: string) => req<Shelf>('/shelves', jsonInit('POST', { name })),
  renameShelf: (id: number, name: string) => req<Shelf>(`/shelves/${id}`, jsonInit('PUT', { name })),
  deleteShelf: (id: number) => req<void>(`/shelves/${id}`, { method: 'DELETE' }),
  setBookShelves: (bookId: number, shelfIds: number[]) =>
    req<Book>(`/books/${bookId}/shelves`, jsonInit('PUT', { shelf_ids: shelfIds })),
  getToc: (id: number) => req<Chapter[]>(`/books/${id}/toc`),
  getBlocks: (id: number, chapterId?: number) =>
    req<Block[]>(
      `/books/${id}/blocks${chapterId != null ? `?chapter_id=${chapterId}` : ''}`,
    ),
  listPassages: (bookId: number) => req<PassageDetail[]>(`/books/${bookId}/passages`),
  listAllPassages: () => req<PassageDetail[]>('/passages'),
  getPassage: (id: number) => req<PassageDetail>(`/passages/${id}`),
  createPassage: (a: PassageAnchorInput) => req<Passage>('/passages', jsonInit('POST', a)),
  addHighlight: (passageId: number, color: string) =>
    req<{ id: number }>(`/passages/${passageId}/highlights`, jsonInit('POST', { color })),
  addNote: (passageId: number, body: string) =>
    req<{ id: number }>('/notes', jsonInit('POST', { passage_id: passageId, body })),
  updateNote: (id: number, body: string) =>
    req<{ id: number }>(`/notes/${id}`, jsonInit('PUT', { body })),
  tagPassage: (passageId: number, name: string) =>
    req<{ tag_id: number }>(`/passages/${passageId}/tags`, jsonInit('POST', { name })),
  deletePassage: (id: number) => req<void>(`/passages/${id}`, { method: 'DELETE' }),
  deleteHighlight: (id: number) => req<void>(`/highlights/${id}`, { method: 'DELETE' }),
  deleteNote: (id: number) => req<void>(`/notes/${id}`, { method: 'DELETE' }),
  untagPassage: (passageId: number, tagId: number) =>
    req<void>(`/passages/${passageId}/tags/${tagId}`, { method: 'DELETE' }),
  getLinks: (passageId: number) => req<Link[]>(`/passages/${passageId}/links`),
  createLink: (fromPassage: number, toPassage: number, note?: string) =>
    req<{ id: number }>(
      `/passages/${fromPassage}/links`,
      jsonInit('POST', { to_passage: toPassage, note: note ?? null }),
    ),
  deleteLink: (id: number) => req<void>(`/links/${id}`, { method: 'DELETE' }),
  listBookSummaries: (bookId: number) => req<Summary[]>(`/books/${bookId}/summaries`),
  createSummary: (scope: 'book' | 'chapter', scopeId: number, body: string) =>
    req<{ id: number }>('/summaries', jsonInit('POST', { scope, scope_id: scopeId, body })),
  deleteSummary: (id: number) => req<void>(`/summaries/${id}`, { method: 'DELETE' }),
  updateSummary: (id: number, body: string, generatedBy?: string) =>
    req<{ id: number }>(`/summaries/${id}`, jsonInit('PUT', { body, generated_by: generatedBy })),
  getPosition: (bookId: number) =>
    req<Position | null>(`/books/${bookId}/position`),
  getLastPosition: () => req<Position | null>('/position'),
  savePosition: (bookId: number, body: { chapter_id: number | null; block_id: number | null }) =>
    req<Position>(`/books/${bookId}/position`, jsonInit('PUT', body)),
  recordReading: (bookId: number, seconds: number) =>
    req<void>(`/books/${bookId}/reading-activity`, jsonInit('POST', { seconds })),
  getLease: () => req<LeaseState>('/lease'),
  acquireLease: () => req<{ held: boolean; holder: string | null }>('/lease/acquire', { method: 'POST' }),
  releaseLease: (discard = false) =>
    req<{ held: boolean; holder: string | null }>(
      `/lease/release${discard ? '?discard=true' : ''}`,
      { method: 'POST' },
    ),
};

export interface Focus {
  version: number;
  book_id: number;
  chapter_id: number | null;
  block_id: number;
  // True on the stale frame the stream replays on (re)connect (vs a live goto).
  replay?: boolean;
}

export type FolioEvent = ({ type: 'focus' } & Focus) | { type: 'changed' };

const RETRY_MS = 5_000;
const listeners = new Set<(e: FolioEvent) => void>();
let source: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let everOpen = false;
let lastFocus: Focus | null = null;

function emit(e: FolioEvent) {
  [...listeners].forEach((l) => l(e));
}

function connect() {
  clearTimeout(retry);
  source?.close();
  const es = new EventSource(`${BASE}/view/stream`);
  source = es;
  es.onopen = () => {
    // Changes made while disconnected were never delivered, so assume there were some.
    if (everOpen) emit({ type: 'changed' });
    everOpen = true;
  };
  es.onmessage = (ev) => {
    let e: FolioEvent;
    try {
      e = JSON.parse(ev.data) as FolioEvent;
    } catch {
      return; // keep-alive / non-JSON frames
    }
    if (e.type === 'focus') {
      // Reconnecting replays the last focus; acting on it twice would move the reader.
      if (e.replay && e.version === lastFocus?.version) return;
      lastFocus = e;
    }
    emit(e);
  };
  es.onerror = () => {
    // The browser retries a dropped connection, but gives up on an error response
    // (e.g. a 502 while the backend restarts).
    if (es.readyState === 2 && source === es) {
      clearTimeout(retry);
      retry = setTimeout(connect, RETRY_MS);
    }
  };
}

// A phone suspends a page in the background and can leave its stream dead but
// apparently open, so start a new one whenever the page comes back.
function onVisible() {
  if (!document.hidden) connect();
}
function onPageShow(e: PageTransitionEvent) {
  if (e.persisted) connect();
}

/** Subscribe to the folio event stream (one connection, shared by the whole app).
 * 'changed' means stored data may differ from what was last fetched. */
export function subscribeEvents(onEvent: (e: FolioEvent) => void): () => void {
  listeners.add(onEvent);
  if (!source) {
    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
  } else if (lastFocus) {
    const focus = lastFocus;
    queueMicrotask(() => {
      if (listeners.has(onEvent)) onEvent({ type: 'focus', ...focus, replay: true });
    });
  }
  return () => {
    listeners.delete(onEvent);
    if (listeners.size) return;
    clearTimeout(retry);
    source?.close();
    source = null;
    everOpen = false;
    lastFocus = null;
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pageshow', onPageShow);
  };
}

export interface AgentSession {
  name: string;
  agent: string;
  created: number;
  attached: number;
  /** The user's label; empty when unlabelled. */
  title: string;
}

export interface AgentConfig {
  agents: string[];
  csrf: string;
}

function csrfInit(method: string, csrf: string, data?: unknown): RequestInit {
  const headers: Record<string, string> = { 'x-csrf-token': csrf };
  if (data !== undefined) headers['content-type'] = 'application/json';
  return { method, headers, body: data !== undefined ? JSON.stringify(data) : undefined };
}

// Distinguish companion login failures so the UI can show the real reason instead
// of always saying "Invalid password".
export type AgentErrorKind = 'unauthorized' | 'locked' | 'network' | 'error';
export class AgentError extends Error {
  readonly kind: AgentErrorKind;
  constructor(kind: AgentErrorKind) {
    super(kind);
    this.name = 'AgentError';
    this.kind = kind;
  }
}

export const agentApi = {
  authCheck: async (): Promise<boolean> => {
    const res = await fetch(`${BASE}/agent/auth-check`);
    return res.status === 204;
  },
  login: async (password: string): Promise<AgentConfig> => {
    let res: Response;
    try {
      res = await fetch(`${BASE}/agent/login`, jsonInit('POST', { password }));
    } catch {
      throw new AgentError('network');
    }
    if (res.status === 401) throw new AgentError('unauthorized');
    if (res.status === 423) throw new AgentError('locked');
    if (!res.ok) throw new AgentError('error');
    return (await res.json()) as AgentConfig;
  },
  config: () => req<AgentConfig>('/agent/config'),
  listSessions: () => req<AgentSession[]>('/agent/sessions'),
  spawn: (agent: string, csrf: string, seed?: { title: string; prompt: string }) =>
    req<{ name: string }>('/agent/sessions', csrfInit('POST', csrf, { agent, ...seed })),
  rename: (name: string, title: string, csrf: string) =>
    req<{ title: string }>(`/agent/sessions/${encodeURIComponent(name)}/title`, csrfInit('PUT', csrf, { title })),
  kill: (name: string, csrf: string) =>
    req<void>(`/agent/sessions/${encodeURIComponent(name)}`, csrfInit('DELETE', csrf)),
  // Composer text: the backend pastes it into the session's tmux pane.
  send: (name: string, text: string, csrf: string) =>
    req<void>(`/agent/sessions/${encodeURIComponent(name)}/send`, csrfInit('POST', csrf, { text })),
};
