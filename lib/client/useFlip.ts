'use client';

import { useLayoutEffect, useRef, type RefObject } from 'react';

/** How long a row takes to slide to its new place. */
const SLIDE_MS = 420;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

/**
 * Past this, the row is not sliding — it is being flung.
 *
 * Measured on Union's board: a departure dropping off moves everything below
 * it up about 104px, one slot, which is exactly the movement worth showing.
 * Filtering the same board to trains only moved rows 796px. Animating that
 * is a screen-high whoosh that says nothing, because the list a row is
 * landing in is not the list it left. Three slots is the cut.
 */
const MAX_SLIDE_PX = 320;

/**
 * Rows that slide to their new position instead of jumping to it.
 *
 * A departure board reorders itself constantly — a train leaves and
 * everything below it moves up a slot, a delay pushes one service past
 * another. Rendered plainly that is a frame of teleportation: you look away
 * for a second and the row you were reading is somewhere else, with nothing
 * to tell you it is the same row.
 *
 * This is the standard first-last-invert-play trick. After React has written
 * the new layout, each row is put back where it used to be with a transform
 * and then released, so the browser animates the difference on the
 * compositor. No layout is forced per frame and the DOM is never touched
 * again once the transition starts.
 *
 * Mark each row with `data-flip-key` and keep the value stable for the life
 * of the thing it represents — the departure's id, not its index, or every
 * row will appear to stay still while the list changes underneath it.
 */
export function useFlip(container: RefObject<HTMLElement | null>, enabled = true) {
  const previous = useRef<Map<string, number>>(new Map());

  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;

    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

    const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-flip-key]'));
    const next = new Map<string, number>();
    const moved: Array<[HTMLElement, number]> = [];

    for (const row of rows) {
      const key = row.dataset.flipKey;
      if (!key) continue;
      /*
        offsetTop, not getBoundingClientRect, and for two reasons that both
        cause the same failure — every row sliding when none of them moved.

        A rect is measured from the viewport, so scrolling the board changes
        it without anything having reordered: scroll 300px, wait for the next
        refresh, and the whole list would slide 300px.

        A rect also includes transforms. Mid-slide a row's rect is wherever
        the animation has got to, so a render landing during one would record
        that as the row's home and slide it back from there.

        offsetTop is the layout position and is blind to both.
      */
      const top = row.offsetTop;
      next.set(key, top);

      const before = previous.current.get(key);
      // A row seen for the first time has nowhere to slide from; it keeps its
      // own entrance animation instead.
      if (before == null || !enabled || reduced) continue;

      const delta = before - top;
      // Sub-pixel drift from a font swap or a rounding change is not a reorder.
      if (Math.abs(delta) < 2) continue;
      if (Math.abs(delta) > MAX_SLIDE_PX) continue;
      moved.push([row, delta]);
    }

    previous.current = next;
    if (moved.length === 0) return;

    for (const [row, delta] of moved) {
      row.style.transition = 'none';
      row.style.transform = `translateY(${delta}px)`;
    }

    const id = requestAnimationFrame(() => {
      for (const [row] of moved) {
        row.style.transition = `transform ${SLIDE_MS}ms ${EASE}`;
        row.style.transform = '';
      }
    });

    return () => cancelAnimationFrame(id);
  });
}
