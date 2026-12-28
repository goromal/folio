import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { BlockList } from './BlockList';
import { anchorToRange, rangeToAnchor } from './anchors';

test('renders each block with data-block-id and its text', () => {
  const { container } = render(
    <BlockList
      blocks={[
        { id: 10, chapter_id: 1, order_idx: 0, type: 'heading', text: 'Chapter One', marks: [] },
        { id: 11, chapter_id: 1, order_idx: 1, type: 'para', text: 'The quick brown fox.', marks: [] },
      ]}
    />,
  );
  const heading = container.querySelector('[data-block-id="10"]')!;
  expect(heading).toHaveAttribute('data-block-type', 'heading');
  expect(heading.textContent).toBe('Chapter One');
  const para = container.querySelector('[data-block-id="11"]')!;
  expect(para.childNodes).toHaveLength(1); // single text node → clean offset mapping
  expect(para.textContent).toBe('The quick brown fox.');
});

test('marks become inline elements without changing the text or its offsets', () => {
  const text = 'He read The Cloud, twice.12';
  const { container } = render(
    <BlockList
      blocks={[{
        id: 1, chapter_id: 1, order_idx: 0, type: 'para', text,
        marks: [[8, 17, 'i'], [12, 24, 'b'], [25, 27, 'sup'], [0, 2, 'mystery']],
      }]}
    />,
  );
  const p = container.querySelector('[data-block-id="1"]')!;
  expect(p.textContent).toBe(text);
  const all = (sel: string) => [...p.querySelectorAll(sel)].map((e) => e.textContent).join('');
  expect(all('em')).toBe('The Cloud');
  expect(all('strong')).toBe('Cloud, twice');
  expect(all('sup')).toBe('12');

  // Every stored anchor resolves to its text, and selecting that text gives it back.
  for (let a = 0; a < text.length; a++) {
    for (const b of [a + 1, text.length]) {
      const anchor = { start_block: 1, start_off: a, end_block: 1, end_off: b };
      const range = anchorToRange(container, anchor)!;
      expect(range.toString()).toBe(text.slice(a, b));
      expect(rangeToAnchor(range)).toEqual(anchor);
    }
  }
});

test('headings carry their level', () => {
  const { container } = render(
    <BlockList blocks={[{ id: 1, chapter_id: 1, order_idx: 0, type: 'heading', text: 'A', level: 2, marks: [] }]} />,
  );
  expect(container.querySelector('[data-level="2"]')).toHaveTextContent('A');
});
