import * as React from 'react';
import { flushSync } from 'react-dom';

/**
 * Animated result swaps for the browse grid, modelled on filterable grids such as Isotope and
 * Shuffle.js: cards that are filtered out fade away, cards that stay glide to their new slot,
 * and new cards fade in, slightly staggered in reading order. The browser does the FLIP work
 * through a same-document View Transition. Timings live in index.css (`.dw-grid-vt`).
 *
 * Only cards on screen get a `view-transition-name`, and only while the transition runs, so a
 * long infinite-scroll list doesn't make the browser snapshot every card.
 * Browsers without View Transitions, and users who prefer reduced motion, get an instant swap.
 */

/** Put this attribute (the listing id) on each card's wrapper in the grid. */
const CARD_ATTR = 'data-vt-card';
const ROOT_CLASS = 'dw-grid-vt';
/** Extra entry delay per new card (ms), capped so a screen full of new cards doesn't drag on. */
const STAGGER = 30;
const STAGGER_MAX = 6;

/** The latest transition (identity only: react-router-dom ships its own ViewTransition type). */
let running: object | null = null;
const named = new Set<HTMLElement>();
let staggerStyle: HTMLStyleElement | null = null;

const vtName = (id: string) => `dw-card-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
const cardsIn = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(`[${CARD_ATTR}]`)];
const onScreen = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight;
};

function canAnimate() {
  return typeof document.startViewTransition === 'function'
    && document.visibilityState === 'visible'
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Runs `commit` (a React state update that swaps the cards) inside a view transition. */
function swapCards(container: HTMLElement | null, commit: () => void) {
  if (!container || !canAnimate()) { commit(); return; }

  // Old state: name the cards that are on screen now.
  const before = new Set<string>();
  for (const el of cardsIn(container)) {
    const id = el.getAttribute(CARD_ATTR);
    if (!id || before.has(id) || !onScreen(el)) continue;
    before.add(id);
    el.style.viewTransitionName = vtName(id);
    named.add(el);
  }
  document.documentElement.classList.add(ROOT_CLASS);

  const update = () => {
    flushSync(commit);
    // New state: cards that stayed keep their name. Name the cards that are now on screen too;
    // the ones that weren't on screen before are entering, so stagger them.
    const taken = new Set<string>();
    const fresh: HTMLElement[] = [];
    for (const el of cardsIn(container)) {
      const id = el.getAttribute(CARD_ATTR);
      if (!id) continue;
      if (el.style.viewTransitionName) taken.add(id);
      else if (onScreen(el)) fresh.push(el);
    }
    const entering: string[] = [];
    for (const el of fresh) {
      const id = el.getAttribute(CARD_ATTR)!;
      if (taken.has(id)) continue; // names must be unique, or the browser skips the transition
      taken.add(id);
      el.style.viewTransitionName = vtName(id);
      named.add(el);
      if (!before.has(id)) entering.push(id);
    }
    if (entering.length) staggerStyle ??= document.head.appendChild(document.createElement('style'));
    if (staggerStyle) {
      staggerStyle.textContent = entering.map((id, i) =>
        `:root.${ROOT_CLASS}::view-transition-new(${vtName(id)}):only-child{animation-delay:calc(var(--dw-card-enter-delay) + ${Math.min(i, STAGGER_MAX) * STAGGER}ms)}`,
      ).join('\n');
    }
  };

  let t: ReturnType<typeof document.startViewTransition>;
  try {
    t = document.startViewTransition(update);
  } catch {
    cleanUp();
    commit();
    return;
  }
  running = t;
  // A newer swap skips this one; that's expected, not an error.
  t.ready.catch(() => {});
  const done = () => { if (running === t) cleanUp(); }; // else a newer swap cleans up when it ends
  t.finished.then(done, done);
}

function cleanUp() {
  running = null;
  document.documentElement.classList.remove(ROOT_CLASS);
  for (const el of named) el.style.viewTransitionName = '';
  named.clear();
  staggerStyle?.remove();
  staggerStyle = null;
}

/**
 * Returns true while a new result set (`setId`) is waiting to be swapped in. Render the previous
 * view meanwhile (see `Hold`); the swap itself then happens inside the view transition.
 */
export function useSwapTransition(setId: unknown, container: React.RefObject<HTMLElement>) {
  const [shown, setShown] = React.useState(() => setId);
  const swapping = shown !== setId;
  React.useEffect(() => {
    if (swapping) swapCards(container.current, () => setShown(() => setId));
  }, [swapping, setId, container]);
  return swapping;
}

/** Renders `children`, except while `hold` is set: then whatever was on screen stays there. */
export function Hold({ hold, children }: { hold: boolean; children: React.ReactNode }) {
  const last = React.useRef(children);
  const out = hold ? last.current : children;
  React.useLayoutEffect(() => { last.current = out; });
  return <>{out}</>;
}
