import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { Paginator, type PaginatorHandle } from './Paginator';

/** Drag one finger across the viewport from (x0,y0) to (x1,y1). The turn is expected
 * to fire on the move, before the finger lifts. */
function swipe(vp: Element, x0: number, y0: number, x1: number, y1: number) {
  fireEvent.touchStart(vp, { touches: [{ clientX: x0, clientY: y0 }] });
  fireEvent.touchMove(vp, { touches: [{ clientX: x1, clientY: y1 }] });
  fireEvent.touchEnd(vp, { changedTouches: [{ clientX: x1, clientY: y1 }] });
}

/** jsdom reports zero layout, so pageCount would collapse to 1 and no page could turn.
 * Stub a viewport/content size for the duration of `body`. */
function withLayout(clientWidth: number, scrollWidth: number, body: () => void) {
  const sizes = { clientWidth, scrollWidth };
  for (const [prop, value] of Object.entries(sizes)) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value });
  }
  try {
    body();
  } finally {
    for (const prop of Object.keys(sizes)) {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
    }
  }
}

test('renders children inside the flow root', () => {
  const { container } = render(
    <Paginator resetKey={1}>
      <p data-block-id="1" data-block-type="para">hello</p>
    </Paginator>,
  );
  const flow = container.querySelector('[data-folio-flow]')!;
  expect(flow).toBeInTheDocument();
  expect(flow.querySelector('[data-block-id="1"]')!.textContent).toBe('hello');
});

test('exposes prev/next controls without throwing on click', async () => {
  render(
    <Paginator resetKey={1}>
      <p data-block-id="1" data-block-type="para">hello</p>
    </Paginator>,
  );
  await userEvent.click(screen.getByRole('button', { name: /next page/i }));
  await userEvent.click(screen.getByRole('button', { name: /previous page/i }));
  expect(screen.getByRole('button', { name: /next page/i })).toBeInTheDocument();
});

test('exposes a goToBlock handle that is safe in jsdom', () => {
  const ref = createRef<PaginatorHandle>();
  render(
    <Paginator ref={ref} resetKey={1}>
      <p data-block-id="1" data-block-type="para">hi</p>
    </Paginator>,
  );
  expect(ref.current).not.toBeNull();
  expect(() => ref.current!.goToBlock(1)).not.toThrow();
});

test('swiping across the viewport turns pages', () => {
  // 400px-wide viewport over 1200px of content -> three pages.
  withLayout(400, 1200, () => {
    const { container } = render(
      <Paginator resetKey={1}>
        <p data-block-id="1" data-block-type="para">hello</p>
      </Paginator>,
    );
    const vp = container.querySelector('[data-folio-flow]')!.parentElement!;
    expect(screen.getByText('1 / 3')).toBeInTheDocument();

    swipe(vp, 300, 100, 100, 110); // leftward -> next page
    expect(screen.getByText('2 / 3')).toBeInTheDocument();

    swipe(vp, 100, 100, 300, 110); // rightward -> previous page
    expect(screen.getByText('1 / 3')).toBeInTheDocument();

    swipe(vp, 300, 100, 280, 300); // short and mostly vertical -> not a page turn
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
  });
});

test('the page turn fires on the move, without waiting for the finger to lift', () => {
  withLayout(400, 1200, () => {
    const { container } = render(
      <Paginator resetKey={1}>
        <p data-block-id="1" data-block-type="para">hello</p>
      </Paginator>,
    );
    const vp = container.querySelector('[data-folio-flow]')!.parentElement!;
    fireEvent.touchStart(vp, { touches: [{ clientX: 300, clientY: 100 }] });
    fireEvent.touchMove(vp, { touches: [{ clientX: 100, clientY: 110 }] });
    // No touchEnd yet — the page must already have turned.
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
  });
});

test('one gesture turns at most one page, however far the finger keeps going', () => {
  withLayout(400, 1200, () => {
    const { container } = render(
      <Paginator resetKey={1}>
        <p data-block-id="1" data-block-type="para">hello</p>
      </Paginator>,
    );
    const vp = container.querySelector('[data-folio-flow]')!.parentElement!;
    fireEvent.touchStart(vp, { touches: [{ clientX: 380, clientY: 100 }] });
    for (const x of [280, 180, 80, 10]) {
      fireEvent.touchMove(vp, { touches: [{ clientX: x, clientY: 100 }] });
    }
    fireEvent.touchEnd(vp, { changedTouches: [{ clientX: 10, clientY: 100 }] });
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
  });
});

test('re-paginates when the reader text size changes', async () => {
  // Same viewport, but the resized text reflows to twice the content width.
  let scrollWidth = 1200;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 });
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get: () => scrollWidth,
  });
  try {
    const { rerender } = render(
      <Paginator resetKey={1} fontSize={18}>
        <p data-block-id="1" data-block-type="para">hello</p>
      </Paginator>,
    );
    expect(screen.getByText('1 / 3')).toBeInTheDocument();

    scrollWidth = 2400; // bigger text -> more columns
    rerender(
      <Paginator resetKey={1} fontSize={24}>
        <p data-block-id="1" data-block-type="para">hello</p>
      </Paginator>,
    );
    // The re-measure is deferred one frame (ThemeProvider writes --reader-fs after
    // this child's effects run), so the new total appears asynchronously.
    expect(await screen.findByText('1 / 6')).toBeInTheDocument();
  } finally {
    for (const prop of ['clientWidth', 'scrollWidth']) {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
    }
  }
});

test('goToBlock lands on the right page when starting from a later page', () => {
  // Block 2 starts on the second page. Rects are live, so both move with the translate.
  const ref = createRef<PaginatorHandle>();
  const orig = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const flow = this.closest<HTMLElement>('[data-folio-flow]');
    const shift = Number(/translateX\((-?\d+)px\)/.exec(flow?.style.transform ?? '')?.[1] ?? 0);
    const x = this.dataset.blockId === '2' ? 400 : 0;
    return new DOMRect(x + shift, 0, 400, 100);
  };
  vi.stubGlobal('DOMRect', class { constructor(public left: number, public top: number, public width: number, public height: number) {} get right() { return this.left + this.width; } });
  try {
    withLayout(400, 2000, () => {
      render(
        <Paginator ref={ref} resetKey={1}>
          <p data-block-id="1">one</p>
          <p data-block-id="2">two</p>
        </Paginator>,
      );
      const next = screen.getByRole('button', { name: /next page/i });
      for (let i = 0; i < 3; i++) fireEvent.click(next);
      expect(screen.getByText('4 / 5')).toBeInTheDocument();
      act(() => ref.current!.goToBlock(2));
      expect(screen.getByText('2 / 5')).toBeInTheDocument();
    });
  } finally {
    HTMLElement.prototype.getBoundingClientRect = orig;
    vi.unstubAllGlobals();
  }
});

test('paging past either edge asks for the neighbouring chapter instead of reporting a page', () => {
  withLayout(400, 800, () => {
    const onPastEdge = vi.fn();
    const onPageBlock = vi.fn();
    const { container } = render(
      <Paginator resetKey={1} onPastEdge={onPastEdge} onPageBlock={onPageBlock}>
        <p data-block-id="1" data-block-type="para">hello</p>
      </Paginator>,
    );
    const vp = container.querySelector('[data-folio-flow]')!.parentElement!;
    swipe(vp, 100, 100, 300, 110); // back from the first page
    expect(onPastEdge).toHaveBeenLastCalledWith(-1);
    expect(onPageBlock).not.toHaveBeenCalled();
    swipe(vp, 300, 100, 100, 110);
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
    expect(onPastEdge).toHaveBeenCalledTimes(1);
    swipe(vp, 300, 100, 100, 110); // on from the last page
    expect(onPastEdge).toHaveBeenLastCalledWith(1);
  });
});

test('switching to one page at a time re-paginates, and back', () => {
  // Content twice as long in one column as in two.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 800 });
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) { return parseFloat(this.style.columnWidth) > 400 ? 4800 : 2400; },
  });
  try {
    const page = (single: boolean) => (
      <Paginator resetKey={1} singlePage={single}><p data-block-id="1">hello</p></Paginator>
    );
    const { rerender } = render(page(false));
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    rerender(page(true));
    expect(screen.getByText('1 / 6')).toBeInTheDocument();
    rerender(page(false));
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
  } finally {
    for (const prop of ['clientWidth', 'scrollWidth']) {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
    }
  }
});

test('goToEnd shows the last page', () => {
  const ref = createRef<PaginatorHandle>();
  withLayout(400, 1200, () => {
    render(<Paginator ref={ref} resetKey={1}><p data-block-id="1">hello</p></Paginator>);
    act(() => ref.current!.goToEnd());
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
  });
});

test('arrow keys typed in a field do not turn pages', () => {
  withLayout(400, 1200, () => {
    render(<><textarea aria-label="note" /><Paginator resetKey={1}><p data-block-id="1">hello</p></Paginator></>);
    fireEvent.keyDown(screen.getByLabelText('note'), { key: 'ArrowRight' });
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
  });
});

test('does not report a page block on initial render (only user page turns report)', () => {
  const onPageBlock = vi.fn();
  render(
    <Paginator resetKey={0} onPageBlock={onPageBlock}>
      <p data-block-id="7" data-block-type="para">hello</p>
    </Paginator>,
  );
  // A programmatic/initial render must NOT report — otherwise a restore jump would
  // clobber the saved position. Reporting is driven only by user page turns (go()).
  expect(onPageBlock).not.toHaveBeenCalled();
});
