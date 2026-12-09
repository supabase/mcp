/**
 * What the components draw for the list: one model from the listing and the
 * visible page (fit layout, `presentList`) or from all its loaded rows (fill
 * layout, `presentAppending`), so no component reads the machine's states.
 * Pure.
 */
import type { IssueSummary } from '@supabase/mcp-server-supabase/show-issues';
import type { Layout } from '../../shared/use-display-mode';
import { activeList, type State as CategoryLists } from './category-lists';
import type { IssueCheck } from './issues-schema';
import {
  type Listing,
  PAGE_SIZE,
  pageWindow,
  type Ready,
  type Tail,
  tailEnded,
} from './issues-list';

/** "1–5 of 23", or "1–5" when the total isn't known. */
export function rangeLabel(start: number, count: number, total?: number) {
  const range =
    count > 1 ? `${start + 1}–${start + count}` : String(start + count);
  return total === undefined ? range : `${range} of ${total}`;
}

/** What the list shows: the page's rows, or what stands in for them. */
export type ListContent =
  /** The tool call that opened the view gave no list. */
  | { status: 'unavailable'; reason: string }
  /** A page of placeholder rows, `rows` of them. */
  | { status: 'loading'; rows: number }
  | { status: 'failed'; message: string }
  /**
   * No issues. With `incompleteChecks`, some checks couldn't be read, so an
   * empty list isn't "no issues".
   */
  | { status: 'empty'; incompleteChecks: boolean }
  | { status: 'ready'; items: IssueSummary[] };

/** More issues exist than were delivered, and this host can't load them. */
export type PartialList = { shown: number; total?: number };

/** The end of an appending list (fill layout), while more can be loaded. */
export type LoadMore =
  /** More exist: the "Load more" button. */
  | { status: 'idle' }
  | { status: 'loading' }
  /** Loading more failed; with `canRetry`, the same page can be asked again. */
  | { status: 'failed'; message: string; canRetry: boolean };

export type ListModel = {
  content: ListContent;
  /** Reloading from the first page. */
  refreshing: boolean;
  /**
   * No rows are known yet: the first page is loading, from the tool result
   * that opened the view or from a refresh, so the whole list is a
   * placeholder. Not while only a later page loads: the pager and the
   * selection are live then.
   */
  loadingAll: boolean;
  /**
   * Refresh can be pressed: not while the first page loads, whether from
   * the tool result that opened the view or from a refresh.
   */
  canRefresh: boolean;
  /** "1–5 of 23" for a page with rows. */
  range?: string;
  /**
   * Once the list has more than one page: the rows per page, whose height
   * the list keeps, and the pager.
   */
  reserve?: number;
  pager?: { hasPrevious: boolean; hasNext: boolean };
  /**
   * Only in an appending list (`presentAppending`), while more issues can be
   * loaded after the rows: "Load more", loading, or why it failed.
   */
  loadMore?: LoadMore;
  /** The page shown, 0-based (see `PageWindow`). */
  page: number;
  /** What a screen reader hears as the list changes: loading, then the page. */
  announce?: string;
  /** What a screen reader must hear at once: why there is no list or page. */
  alert?: string;
  notices: {
    /** Categories whose checks couldn't be read. */
    unreadChecks: IssueCheck[];
    /** Rows that couldn't be shown. */
    dropped: number;
    partial?: PartialList;
  };
};

const LOADING_ANNOUNCEMENT = 'Loading issues';
const LOADING_MORE_ANNOUNCEMENT = 'Loading more issues';

const noNotices: ListModel['notices'] = { unreadChecks: [], dropped: 0 };

/** The list as drawn for view page `page` (0-based) of `pageSize` rows. */
export function presentList(
  listing: Listing,
  page: number,
  pageSize: number
): ListModel {
  const unpaged = {
    page: 0,
    notices: noNotices,
    loadingAll: false,
  };
  switch (listing.status) {
    case 'opening':
    case 'loading':
      return {
        ...unpaged,
        content: { status: 'loading', rows: pageSize },
        loadingAll: true,
        refreshing: listing.status === 'loading' && listing.refresh,
        canRefresh: false,
        announce: LOADING_ANNOUNCEMENT,
      };
    case 'unavailable':
      return {
        ...unpaged,
        content: { status: 'unavailable', reason: listing.reason },
        refreshing: false,
        canRefresh: true,
        alert: `Issues are unavailable. ${listing.reason}`,
      };
    case 'failed':
      return {
        ...unpaged,
        content: { status: 'failed', message: listing.message },
        refreshing: false,
        canRefresh: true,
        alert: listing.message,
      };
    case 'ready':
      return presentReady(listing, page, pageSize);
    default:
      return listing satisfies never;
  }
}

/** The notices over a ready listing, whichever way its rows are shown. */
function noticesOf(listing: Ready): ListModel['notices'] {
  const { items, tail, total } = listing;
  return {
    unreadChecks: listing.checks.filter(
      (check) => check.status === 'unavailable'
    ),
    dropped: listing.dropped,
    partial:
      tail.status === 'unreachable'
        ? { shown: items.length, total }
        : undefined,
  };
}

function presentReady(
  listing: Ready,
  page: number,
  pageSize: number
): ListModel {
  const { items, tail, total } = listing;
  const visible = pageWindow(listing, page, pageSize);
  const { rows } = visible;
  const notices = noticesOf(listing);
  const { unreadChecks } = notices;
  const range =
    rows.status === 'ready' && rows.items.length > 0
      ? rangeLabel(visible.start, rows.items.length, total)
      : undefined;
  const multiPage = items.length > pageSize || !tailEnded(tail);

  const base = {
    loadingAll: false,
    refreshing: false,
    canRefresh: true,
    range,
    reserve: multiPage ? pageSize : undefined,
    pager: multiPage
      ? { hasPrevious: visible.hasPrevious, hasNext: visible.hasNext }
      : undefined,
    page: visible.page,
    notices,
  };

  switch (rows.status) {
    case 'loading':
      return {
        ...base,
        content: { status: 'loading', rows: pageSize },
        announce: LOADING_ANNOUNCEMENT,
      };
    case 'failed':
      return {
        ...base,
        content: { status: 'failed', message: rows.message },
        alert: rows.message,
      };
    case 'ready':
      return rows.items.length === 0
        ? {
            ...base,
            content: {
              status: 'empty',
              incompleteChecks: unreadChecks.length > 0,
            },
            announce: 'No issues found',
          }
        : {
            ...base,
            content: { status: 'ready', items: rows.items },
            announce: `Issues ${range}`,
          };
    default:
      return rows satisfies never;
  }
}

/** The end of an appending list, for its tail; nothing once no more can load. */
function loadMoreOf(tail: Tail): LoadMore | undefined {
  switch (tail.status) {
    case 'more':
      return { status: 'idle' };
    case 'loading':
      return { status: 'loading' };
    case 'failed':
      return {
        status: 'failed',
        message: tail.message,
        canRetry: tail.cursor !== undefined,
      };
    case 'end':
    case 'unreachable':
      return undefined;
    default:
      return tail satisfies never;
  }
}

/**
 * The list as drawn in fill layout: every loaded row, in one list that grows
 * as "Load more" appends the next server page, with no pager. Until the first
 * page is in, the same as `presentList`, with `skeletonRows` placeholder rows.
 * Takes one listing, so it can draw any one of several (one per category).
 */
export function presentAppending(
  listing: Listing,
  skeletonRows: number
): ListModel {
  if (listing.status !== 'ready') {
    return presentList(listing, 0, skeletonRows);
  }
  const { items, tail, total } = listing;
  const notices = noticesOf(listing);
  const loadMore = loadMoreOf(tail);
  const range =
    items.length > 0 ? rangeLabel(0, items.length, total) : undefined;
  const base = {
    loadingAll: false,
    refreshing: false,
    canRefresh: true,
    range,
    loadMore,
    page: 0,
    notices,
    alert: loadMore?.status === 'failed' ? loadMore.message : undefined,
  };
  if (items.length === 0 && !loadMore) {
    return {
      ...base,
      content: {
        status: 'empty',
        incompleteChecks: notices.unreadChecks.length > 0,
      },
      announce: 'No issues found',
    };
  }
  return {
    ...base,
    content: { status: 'ready', items },
    announce:
      loadMore?.status === 'loading'
        ? LOADING_MORE_ANNOUNCEMENT
        : range && `Issues ${range}`,
  };
}

/**
 * The list of the filter shown, as drawn: fill every loaded row, fit the
 * view page `page` of `pageSize` rows.
 */
export function presentLists(
  lists: CategoryLists,
  layout: Layout,
  page: number,
  pageSize: number
): ListModel {
  const { listing } = activeList(lists);
  return layout === 'fill'
    ? presentAppending(listing, PAGE_SIZE)
    : presentList(listing, page, pageSize);
}
