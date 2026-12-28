import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { BlockList } from './BlockList';
import type { Image } from './Picture';
import { anchorToRange, rangeToAnchor } from './anchors';

test('renders each block with data-block-id and its text', () => {
  const { container } = render(
    <BlockList
      blocks={[
        { id: 10, chapter_id: 1, order_idx: 0, type: 'heading', text: 'Chapter One', marks: [], images: [] },
        { id: 11, chapter_id: 1, order_idx: 1, type: 'para', text: 'The quick brown fox.', marks: [], images: [] },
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
        marks: [[8, 17, 'i'], [12, 24, 'b'], [25, 27, 'sup'], [0, 2, 'mystery']], images: [],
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
    <BlockList blocks={[{ id: 1, chapter_id: 1, order_idx: 0, type: 'heading', text: 'A', level: 2, marks: [], images: [] }]} />,
  );
  expect(container.querySelector('[data-level="2"]')).toHaveTextContent('A');
});

describe('pictures', () => {
  const image = (over: Partial<Image>): Image => ({
    src: '/books/1/images/1?v=0', width: 1200, height: 900, css_width: null, alt: '',
    off: 0, inline: false, ...over,
  });
  const show = (images: Image[], text = 'The sign means go.') => render(
    <BlockList blocks={[{
      id: 1, chapter_id: 1, order_idx: 0, type: 'para', text, marks: [[4, 8, 'i']], images,
    }]} />,
  ).container.querySelector('[data-block-id="1"]')!;

  test('sit around or in the text without changing it or its offsets', () => {
    const p = show([
      image({ src: 'before' }), image({ src: 'line', off: 9, inline: true, width: 40, height: 20 }),
      image({ src: 'after', off: 18 }),
    ]);
    expect(p.textContent).toBe('The sign means go.');
    const imgs = [...p.querySelectorAll('img')];
    expect(imgs.map((i) => i.getAttribute('src'))).toEqual(['before', 'line', 'after']);
    const textBefore = (el: Element) => {
      const r = document.createRange();
      r.setStart(p, 0);
      r.setEndBefore(el);
      return r.toString();
    };
    expect(imgs.map(textBefore)).toEqual(['', 'The sign ', 'The sign means go.']);
    const a = { start_block: 1, start_off: 4, end_block: 1, end_off: 14 };
    const range = anchorToRange(document.body, a)!;
    expect(range.toString()).toBe('sign means');
    expect(rangeToAnchor(range)).toEqual(a);
    // A selection dragged onto the picture still belongs to the block.
    range.setEndAfter(imgs[2]);
    expect(rangeToAnchor(range)).toEqual({ ...a, end_off: 18 });
  });

  test('enlarge on click, without the click or its keys reaching the page', () => {
    const onPage = vi.fn();
    render(
      <div onClick={onPage}>
        <BlockList blocks={[{
          id: 1, chapter_id: 1, order_idx: 0, type: 'para', text: 'x', marks: [],
          images: [image({ alt: 'A map' })],
        }]} />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Enlarge picture: A map' }));
    const dialog = document.querySelector('dialog')!;
    fireEvent.click(dialog.querySelector('img')!);
    expect(dialog).toHaveAttribute('data-zoomed');
    fireEvent.click(dialog.querySelector('button')!);
    expect(document.querySelector('dialog')).toBeNull();
    expect(onPage).not.toHaveBeenCalled();
  });
});
