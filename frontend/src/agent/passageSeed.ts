import type { PassageDetail } from '../api/client';

/** What a new agent session starts from: its label and its opening message. */
export interface AgentSeed {
  title: string;
  prompt: string;
}

const MAX_QUOTE = 1200; // the agent can read the rest; the backend caps the whole message

export function passageUrl(p: PassageDetail): string {
  const chapter = p.chapter_id != null ? `&ch=${p.chapter_id}` : '';
  return `${window.location.origin}/folio/#/book/${p.book_id}?focus=${p.start_block}${chapter}`;
}

export function passageSeed(p: PassageDetail, text: string): AgentSeed {
  const flat = (text || p.preview || '').replace(/\s+/g, ' ').trim();
  const quote = flat.length > MAX_QUOTE ? `${flat.slice(0, MAX_QUOTE)}…` : flat;
  const chapter = p.chapter_id != null ? `, chapter ${p.chapter_id}` : '';
  return {
    title: flat.length > 60 ? `${flat.slice(0, 59).trimEnd()}…` : flat || `Passage ${p.id}`,
    prompt: [
      `I want to talk about a passage I highlighted in Folio: ${passageUrl(p)}`,
      `It is passage ${p.id} (book ${p.book_id}${chapter}, blocks ${p.start_block} to ${p.end_block}).`,
      ...(quote ? ['', `> ${quote}`] : []),
      '',
      'Load the passage with folio_get_passage to see my notes and tags on it, and read the text around it. '
        + 'Then tell me briefly that you are ready, and wait for my question.',
    ].join('\n'),
  };
}
