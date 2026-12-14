import { useEffect, useRef } from 'react';
import '../../shared/button.css';
import { WarningIcon } from '../../shared/icons';
import { plural, TYPE_NAMES } from './labels';
import type { Filtering } from './use-issues';

/**
 * The category filter, in fill layout: one button per category, always in
 * view (no menu, which the host's frame would clip), the one shown pressed.
 * They are the flush segments of one strip, on one line: in a view too
 * narrow for all of them the strip scrolls sideways, and the pressed segment
 * is scrolled into view when it changes. Each shows its category's issue
 * count once the counts are in, and in its name ("Security, 4 issues"); a
 * category whose check failed shows a warning instead, and stays pressable,
 * to show why. While the counts load, each count is a placeholder of a short
 * number's width.
 */
export function CategoryFilter({
  active,
  options,
  counts,
  countsLoading,
  disabled,
  select,
}: Filtering) {
  const scroller = useRef<HTMLDivElement>(null);

  // Keep the pressed segment in view as the control scrolls. `block: nearest`
  // leaves the page where it is; the guard is for jsdom, which lacks the method.
  useEffect(() => {
    const pressed = scroller.current?.querySelector('[aria-pressed="true"]');
    if (pressed && typeof pressed.scrollIntoView === 'function') {
      pressed.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [active]);

  return (
    <div
      className="category-filter"
      role="group"
      aria-label="Filter issues by category"
    >
      <div ref={scroller} data-slot="options">
        {options.map((option) => {
          const name = TYPE_NAMES[option];
          const count = counts?.[option];
          return (
            <button
              key={option}
              type="button"
              data-size="sm"
              data-slot="option"
              aria-pressed={option === active}
              aria-label={
                count === undefined
                  ? undefined
                  : count === null
                    ? `${name}, could not be read`
                    : `${name}, ${plural(count, 'issue')}`
              }
              disabled={disabled}
              onClick={() => select(option)}
            >
              {name}
              {count === null ? (
                <span data-slot="count" data-state="failed">
                  <WarningIcon size={12} />
                </span>
              ) : count !== undefined ? (
                <span data-slot="count">{count}</span>
              ) : (
                countsLoading && (
                  <span data-slot="count" data-state="loading" aria-hidden />
                )
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
