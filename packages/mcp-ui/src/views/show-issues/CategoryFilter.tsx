import '../../shared/button.css';
import { WarningIcon } from '../../shared/icons';
import type { IssueType } from './issues-schema';
import type { Filtering } from './use-issues';

/** Each type's name, as its filter button and the fit heading show it. */
export const TYPE_NAMES: Record<IssueType, string> = {
  all: 'All',
  security: 'Security',
  performance: 'Performance',
  health: 'Health',
};

const issueCount = (count: number) =>
  `${count} ${count === 1 ? 'issue' : 'issues'}`;

/**
 * The category filter, in fill layout: one button per category, always in
 * view (no menu, which the host's frame would clip), the one shown pressed.
 * The buttons wrap onto a second line in a narrow view rather than scroll.
 * Each shows its category's issue count once the counts are in, and in its
 * name ("Security, 4 issues"); a category whose check failed shows a warning
 * instead, and stays pressable, to show why. While the counts load, each
 * count is a placeholder of a short number's width.
 */
export function CategoryFilter({
  active,
  options,
  counts,
  countsLoading,
  disabled,
  select,
}: Filtering) {
  return (
    <div
      className="category-filter"
      role="group"
      aria-label="Filter issues by category"
    >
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
                  : `${name}, ${issueCount(count)}`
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
  );
}
