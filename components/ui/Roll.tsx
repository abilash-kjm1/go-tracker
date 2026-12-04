'use client';

import clsx from 'clsx';
import { useEffect, useState } from 'react';
import { rollCells, rollDelayMs } from '@/lib/client/roll';

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

/**
 * A value whose digits roll when they change.
 *
 * Each digit is a window one line tall over a stacked column of 0-9, and the
 * column is moved by a transform. So the browser animates it on the
 * compositor, nothing re-renders while it moves, and twenty of these on a
 * departure board cost about as much as one.
 *
 * The direction falls out of the maths rather than being decided: 14 to 13
 * moves the column down, 13 to 14 moves it back up. A countdown therefore
 * rolls downwards, which is the way a countdown should go.
 *
 * It does not roll on first paint. A board arriving with every number
 * spinning up from zero looks like a slot machine being pulled, and worse,
 * it animates values that did not change.
 *
 * The reachable text is the plain value. A screen reader gets "13 min", not
 * ten columns of digits, and the visual cells are hidden from it entirely.
 */
export function Roll({
  value,
  className,
  stepMs = 45,
}: {
  value: string;
  className?: string;
  /** Gap between neighbouring digits in the cascade. */
  stepMs?: number;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const cells = rollCells(value);

  return (
    <span className={clsx('roll', className)}>
      <span className="sr-only">{value}</span>
      <span aria-hidden className="roll-row">
        {cells.map((cell) =>
          cell.digit == null ? (
            <span key={cell.key} className="roll-plain">
              {cell.char === ' ' ? ' ' : cell.char}
            </span>
          ) : (
            <span key={cell.key} className="roll-cell">
              <span
                className="roll-col"
                style={{
                  transform: `translateY(${-cell.digit * 10}%)`,
                  // Before the first frame there is nothing to roll from, so
                  // the column is placed rather than moved.
                  transitionDuration: ready ? undefined : '0ms',
                  transitionDelay: ready ? `${rollDelayMs(cell, stepMs)}ms` : '0ms',
                }}
              >
                {DIGITS.map((d) => (
                  <span key={d} className="roll-digit">
                    {d}
                  </span>
                ))}
              </span>
            </span>
          ),
        )}
      </span>
    </span>
  );
}
