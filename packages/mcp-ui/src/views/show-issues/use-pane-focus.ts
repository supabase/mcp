/**
 * Keeps keyboard focus in the list pane (fill layout) when what has it goes
 * away: Load more once the page it asked for is in. Finds rows and the end
 * of the list by the selectors their components export.
 */
import { type RefObject, useRef } from 'react';
import { ROW_SELECTORS } from './IssueRow';
import type { ListContent } from './list-model';
import { LOAD_MORE_SELECTORS } from './LoadMore';

export function usePaneFocus({
  pane,
  content,
}: {
  /** The list pane, in fill layout. */
  pane: RefObject<HTMLDivElement | null>;
  /** The list's content as drawn: where an appended page starts. */
  content: ListContent;
}) {
  /** Refresh, in the view's header: the way on when Load more can't be. */
  const refresh = useRef<HTMLButtonElement>(null);

  /**
   * Asks for the next page with `load` (Load more, or Retry), and keeps
   * keyboard focus that the answer takes Load more away from: at the end of
   * the list, it moves to the first row the answer appended; when the server
   * rejected the cursor, to Refresh, the way on. Rows without a checkbox have
   * nothing to focus, so Refresh then too.
   */
  const appendPage = async (load: () => Promise<boolean>) => {
    const from = content.status === 'ready' ? content.items.length : 0;
    const hadFocus = !!pane.current
      ?.querySelector(LOAD_MORE_SELECTORS.root)
      ?.contains(document.activeElement);
    if (!(await load()) || !hadFocus) return;
    const root = pane.current;
    // The view has left fill layout, or the host has focus.
    if (!root || !document.hasFocus()) return;
    // Focus is still on Load more, or where the user put it.
    const focused = document.activeElement;
    if (focused && focused !== document.body) return;
    const end = root.querySelector(LOAD_MORE_SELECTORS.root);
    if (end?.querySelector(LOAD_MORE_SELECTORS.action)) return;
    const row = root.querySelectorAll(ROW_SELECTORS.row)[from];
    const target =
      (end ? undefined : row?.querySelector(ROW_SELECTORS.checkbox)) ??
      refresh.current;
    if (target instanceof HTMLElement) target.focus();
  };

  return { refresh, appendPage };
}
