import { afterEach, expect, test, vi } from 'vitest';
import { resetTurnPace, turnPage } from './pageTurn';

const doc = document as unknown as { startViewTransition?: unknown };
afterEach(() => { delete doc.startViewTransition; vi.unstubAllGlobals(); });

function stub() {
  let finish = () => {};
  const skipTransition = vi.fn();
  const start = vi.fn((cb: () => void) => {
    cb();
    return { ready: Promise.resolve(), finished: new Promise<void>((r) => { finish = r; }), skipTransition };
  });
  doc.startViewTransition = start;
  return { start, skipTransition, finish: async () => { finish(); await Promise.resolve(); await Promise.resolve(); } };
}

test('applies the update directly where view transitions are unsupported', () => {
  const update = vi.fn();
  turnPage(1, update);
  expect(update).toHaveBeenCalledTimes(1);
});

test('animates in the direction of the turn; a turn made mid-animation is immediate', async () => {
  const s = stub();
  const update = vi.fn();
  turnPage(-1, update);
  expect(document.documentElement.dataset.turn).toBe('prev');
  turnPage(1, update);
  expect(s.start).toHaveBeenCalledTimes(1);
  expect(s.skipTransition).toHaveBeenCalled();
  expect(update).toHaveBeenCalledTimes(2);
  await s.finish();
  turnPage(1, update);
  expect(s.start).toHaveBeenCalledTimes(2);
  expect(document.documentElement.dataset.turn).toBe('next');
  await s.finish();
});

test('stops animating after two late starts, until the next chapter', async () => {
  const s = stub();
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 400));
  try {
    for (let i = 0; i < 4; i++) { turnPage(1, () => {}); await s.finish(); }
    expect(s.start).toHaveBeenCalledTimes(2);
    resetTurnPace();
    turnPage(1, () => {});
    expect(s.start).toHaveBeenCalledTimes(3);
    await s.finish();
  } finally {
    clock.mockRestore();
    resetTurnPace();
  }
});

test('does not animate when the user prefers reduced motion', () => {
  const s = stub();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const update = vi.fn();
  turnPage(1, update);
  expect(s.start).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledTimes(1);
});
