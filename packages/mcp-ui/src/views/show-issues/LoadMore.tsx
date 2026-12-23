import '../../shared/button.css';
import { SpinnerIcon } from '../../shared/icons';
import { Message } from '../../shared/Message';
import type { LoadMore as LoadMoreState } from './list-model';

/** How `usePaneFocus` finds the end of the list, and its button. */
export const LOAD_MORE_SELECTORS = {
  root: '.load-more',
  action: '[data-slot="action"]',
} as const;

/**
 * The end of the list in fill layout: "Load more" appends the next server
 * page under the rows. While it loads, the button stays, with a spinner, so
 * keyboard focus stays on it. A failure shows why on this line, under the
 * rows already loaded, and Retry asks for the same page again, unless the
 * server rejected the cursor: then Refresh, in the header, starts over.
 */
export function LoadMore({
  state,
  onLoadMore,
  onRetry,
}: {
  state: LoadMoreState;
  onLoadMore: () => void;
  onRetry: () => void;
}) {
  const loading = state.status === 'loading';
  const failed = state.status === 'failed';
  return (
    <div className="load-more" data-state={state.status}>
      {failed && <Message tone="error">{state.message}</Message>}
      {(!failed || state.canRetry) && (
        <button
          type="button"
          className="ghost"
          data-size="sm"
          data-slot="action"
          // Not `disabled`, which would drop keyboard focus; a second press
          // while it loads does nothing.
          aria-disabled={loading || undefined}
          onClick={loading ? undefined : failed ? onRetry : onLoadMore}
        >
          {loading && <SpinnerIcon size={12} />}
          {failed ? 'Retry' : 'Load more'}
        </button>
      )}
    </div>
  );
}
