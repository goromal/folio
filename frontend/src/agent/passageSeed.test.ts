import { expect, test } from 'vitest';
import type { PassageDetail } from '../api/client';
import { passageSeed } from './passageSeed';

const passage: PassageDetail = {
  id: 5, book_id: 7, start_block: 11, start_off: 0, end_block: 12, end_off: 3,
  highlights: [], notes: [], tags: [], preview: 'preview', chapter_id: 3, link_count: 0,
};

test('links to the passage and quotes it', () => {
  const { title, prompt } = passageSeed(passage, 'the good\nwill');
  expect(title).toBe('the good will');
  expect(prompt).toContain(`${window.location.origin}/folio/#/book/7?focus=11&ch=3`);
  expect(prompt).toContain('passage 5');
  expect(prompt).toContain('> the good will');
});

test('stays under the backend cap for a long non-Latin passage', () => {
  const { prompt } = passageSeed(passage, '漢'.repeat(50_000));
  expect(new TextEncoder().encode(prompt).length).toBeLessThan(8192);
});
