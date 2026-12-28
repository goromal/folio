import { flushSync } from 'react-dom';
import './pageTurn.css';

let turning: ReturnType<typeof document.startViewTransition> | null = null;

// Snapshotting costs more the longer the chapter: ~20ms for most, but over half a second
// for a 1,900-block one on a slow device. After two late starts in a row, the rest of the
// chapter turns instantly rather than sluggishly.
const LATE_MS = 250;
let lateStarts = 0;

/** A new chapter gets a fresh chance to animate. */
export function resetTurnPace() {
  lateStarts = 0;
}

/**
 * Apply `update` (a state change that swaps the visible page) with a page-turn
 * animation: forward lifts the old page off to the left, back lays the previous one over.
 *
 * Uses a view transition, so what moves is a snapshot of the visible page. Never animate
 * the chapter's flow element itself: see Paginator.module.css for what that costs.
 *
 * Turns without animating where that isn't supported, when the user prefers reduced
 * motion, when this chapter has proved too heavy, and when a turn is already under way, so paging quickly never queues.
 */
export function turnPage(direction: 1 | -1, update: () => void) {
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!document.startViewTransition || still || turning || lateStarts >= 2) {
    turning?.skipTransition();
    update();
    return;
  }
  document.documentElement.dataset.turn = direction > 0 ? 'next' : 'prev';
  const asked = performance.now();
  const t = document.startViewTransition(() => flushSync(update));
  turning = t;
  const done = () => { if (turning === t) turning = null; };
  t.ready.then(
    () => { lateStarts = performance.now() - asked > LATE_MS ? lateStarts + 1 : 0; },
    () => {}, // skipped; the update still applies
  );
  t.finished.then(done, done);
}
