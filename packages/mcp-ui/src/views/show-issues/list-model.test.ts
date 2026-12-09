import type { IssueSummary } from '@supabase/mcp-server-supabase/show-issues';
import { describe, expect, it } from 'vitest';
import {
  categoryListsTransition,
  initialCategoryLists,
  type State as CategoryLists,
} from './category-lists';
import type { Ready } from './issues-list';
import {
  presentAppending,
  presentList,
  presentLists,
  rangeLabel,
} from './list-model';

const issue = (n: number): IssueSummary => ({
  id: `check_${n}`,
  category: 'security',
  title: `Check ${n}`,
  severity: 'warning',
  affected_count: 1,
});
const issues = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => issue(from + i));

const ready = (
  items: IssueSummary[],
  tail: Ready['tail'] = { status: 'end' },
  over: Partial<Ready> = {}
): Ready => ({ status: 'ready', items, checks: [], dropped: 0, tail, ...over });

const noNotices = { unreadChecks: [], dropped: 0 };

describe('presentList', () => {
  describe('before there are rows', () => {
    it('shows loading rows while waiting for the tool result, with Refresh disabled but no spinner', () => {
      expect(presentList({ status: 'opening' }, 2, 5)).toEqual({
        content: { status: 'loading', rows: 5 },
        refreshing: false,
        canRefresh: false,
        loadingAll: true,
        page: 0,
        announce: 'Loading issues',
        notices: noNotices,
      });
    });

    it('shows loading rows and the Refresh spinner while the first page reloads', () => {
      const model = presentList({ status: 'loading', refresh: true }, 0, 4);
      expect(model.content).toEqual({ status: 'loading', rows: 4 });
      expect(model.refreshing).toBe(true);
      expect(model.canRefresh).toBe(false);
      expect(model.loadingAll).toBe(true);
      expect(model.announce).toBe('Loading issues');
    });

    it("shows loading rows without the spinner while a category's first page loads", () => {
      const model = presentList({ status: 'loading', refresh: false }, 0, 4);
      expect(model.content).toEqual({ status: 'loading', rows: 4 });
      expect(model.refreshing).toBe(false);
      expect(model.canRefresh).toBe(false);
      expect(model.loadingAll).toBe(true);
    });

    it('says why the tool call gave no list, at once', () => {
      expect(
        presentList(
          { status: 'unavailable', reason: 'Project not found' },
          0,
          5
        )
      ).toEqual({
        content: { status: 'unavailable', reason: 'Project not found' },
        refreshing: false,
        canRefresh: true,
        loadingAll: false,
        page: 0,
        alert: 'Issues are unavailable. Project not found',
        notices: noNotices,
      });
    });

    it('shows a failed first page, with no paging', () => {
      expect(presentList({ status: 'failed', message: 'gone' }, 2, 5)).toEqual({
        content: { status: 'failed', message: 'gone' },
        refreshing: false,
        canRefresh: true,
        loadingAll: false,
        page: 0,
        alert: 'gone',
        notices: noNotices,
      });
    });
  });

  describe('a ready list', () => {
    it('shows one page without a pager', () => {
      const model = presentList(
        ready(issues(0, 2), { status: 'end' }, { total: 2 }),
        0,
        5
      );
      expect(model).toEqual({
        content: { status: 'ready', items: issues(0, 2) },
        refreshing: false,
        canRefresh: true,
        loadingAll: false,
        range: '1–2 of 2',
        reserve: undefined,
        pager: undefined,
        page: 0,
        announce: 'Issues 1–2 of 2',
        notices: { ...noNotices, partial: undefined },
      });
    });

    it('pages a longer list and keeps a full page of height', () => {
      const model = presentList(ready(issues(0, 12)), 2, 5);
      expect(model.content).toEqual({ status: 'ready', items: issues(10, 12) });
      expect(model.range).toBe('11–12');
      expect(model.reserve).toBe(5);
      expect(model.pager).toEqual({ hasPrevious: true, hasNext: false });
      expect(model.page).toBe(2);
    });

    it('pages a single loaded page when the server has more', () => {
      const model = presentList(
        ready(issues(0, 3), { status: 'more', cursor: 'c1' }),
        0,
        5
      );
      expect(model.pager).toBeDefined();
      expect(model.reserve).toBe(5);
    });

    it('shows a page beyond the loaded rows as loading', () => {
      const model = presentList(
        ready(issues(0, 20), { status: 'more', cursor: 'c1' }),
        4,
        5
      );
      expect(model.content).toEqual({ status: 'loading', rows: 5 });
      // Only that page is loading, not the list.
      expect(model.loadingAll).toBe(false);
      expect(model.announce).toBe('Loading issues');
      expect(model.range).toBeUndefined();
    });

    it('shows no Refresh spinner while more loads', () => {
      const model = presentList(
        ready(issues(0, 20), { status: 'loading', cursor: 'c1' }),
        4,
        5
      );
      expect(model.refreshing).toBe(false);
      expect(model.canRefresh).toBe(true);
      expect(model.loadingAll).toBe(false);
    });

    it('shows a failed next page on that page, at once', () => {
      const model = presentList(
        ready(issues(0, 20), { status: 'failed', message: 'down' }),
        4,
        5
      );
      expect(model.content).toEqual({ status: 'failed', message: 'down' });
      expect(model.alert).toBe('down');
      expect(model.announce).toBeUndefined();
      expect(model.pager).toEqual({ hasPrevious: true, hasNext: false });
    });

    it('says no issues for an empty list', () => {
      const model = presentList(ready([]), 0, 5);
      expect(model.content).toEqual({
        status: 'empty',
        incompleteChecks: false,
      });
      expect(model.announce).toBe('No issues found');
      expect(model.range).toBeUndefined();
    });

    it("never says no issues when a category couldn't be read", () => {
      const check = {
        type: 'health',
        status: 'unavailable',
        reason: 'Service Unavailable',
      } as const;
      const model = presentList(
        ready(
          [],
          { status: 'end' },
          {
            checks: [{ type: 'security', status: 'complete' }, check],
          }
        ),
        0,
        5
      );
      expect(model.content).toEqual({
        status: 'empty',
        incompleteChecks: true,
      });
      expect(model.notices.unreadChecks).toEqual([check]);
    });

    it('does not warn about a category the platform does not offer', () => {
      const model = presentList(
        ready(
          [],
          { status: 'end' },
          {
            checks: [
              { type: 'security', status: 'complete' },
              {
                type: 'health',
                status: 'unsupported',
                reason: 'Health issues are not supported by this platform',
              },
            ],
          }
        ),
        0,
        5
      );
      expect(model.content).toEqual({
        status: 'empty',
        incompleteChecks: false,
      });
      expect(model.notices.unreadChecks).toEqual([]);
    });

    it('warns only about the unavailable check beside an unsupported one', () => {
      const unavailable = {
        type: 'performance',
        status: 'unavailable',
        reason: 'Service Unavailable',
      } as const;
      const model = presentList(
        ready(
          [],
          { status: 'end' },
          {
            checks: [unavailable, { type: 'health', status: 'unsupported' }],
          }
        ),
        0,
        5
      );
      expect(model.content).toEqual({
        status: 'empty',
        incompleteChecks: true,
      });
      expect(model.notices.unreadChecks).toEqual([unavailable]);
    });

    it('reports rows that could not be read', () => {
      const model = presentList(
        ready(issues(0, 1), { status: 'end' }, { dropped: 2 }),
        0,
        5
      );
      expect(model.notices.dropped).toBe(2);
    });
  });

  describe('more the host cannot fetch', () => {
    it('pages the delivered rows and says the list is partial', () => {
      const model = presentList(
        ready(issues(0, 20), { status: 'unreachable' }, { total: 23 }),
        3,
        5
      );
      expect(model.range).toBe('16–20 of 23');
      expect(model.pager).toEqual({ hasPrevious: true, hasNext: false });
      expect(model.notices.partial).toEqual({ shown: 20, total: 23 });
    });

    it('has no pager when the delivered rows fit one page', () => {
      const model = presentList(
        ready(issues(0, 3), { status: 'unreachable' }),
        0,
        5
      );
      expect(model.pager).toBeUndefined();
      expect(model.reserve).toBeUndefined();
      expect(model.notices.partial).toEqual({ shown: 3, total: undefined });
    });
  });
});

describe('presentAppending', () => {
  it('shows every loaded row, with Load more and no pager, while more exist', () => {
    expect(
      presentAppending(
        ready(issues(0, 20), { status: 'more', cursor: 'c1' }, { total: 23 }),
        5
      )
    ).toEqual({
      content: { status: 'ready', items: issues(0, 20) },
      loadingAll: false,
      refreshing: false,
      canRefresh: true,
      range: '1–20 of 23',
      loadMore: { status: 'idle' },
      page: 0,
      announce: 'Issues 1–20 of 23',
      notices: noNotices,
    });
  });

  it('keeps the rows while more load', () => {
    const model = presentAppending(
      ready(issues(0, 20), { status: 'loading', cursor: 'c1' }),
      5
    );
    expect(model.content).toEqual({ status: 'ready', items: issues(0, 20) });
    expect(model.loadMore).toEqual({ status: 'loading' });
    expect(model.announce).toBe('Loading more issues');
  });

  it('keeps the rows when loading more fails, and offers a retry with a cursor', () => {
    const model = presentAppending(
      ready(issues(0, 20), { status: 'failed', message: 'down', cursor: 'c1' }),
      5
    );
    expect(model.content).toEqual({ status: 'ready', items: issues(0, 20) });
    expect(model.loadMore).toEqual({
      status: 'failed',
      message: 'down',
      canRetry: true,
    });
    expect(model.alert).toBe('down');
  });

  it('offers no retry when the server rejected the cursor', () => {
    const model = presentAppending(
      ready(issues(0, 20), { status: 'failed', message: 'changed' }),
      5
    );
    expect(model.loadMore).toEqual({
      status: 'failed',
      message: 'changed',
      canRetry: false,
    });
  });

  it('has no Load more once every issue is loaded, or the host cannot load more', () => {
    expect(presentAppending(ready(issues(0, 23)), 5).loadMore).toBeUndefined();
    const partial = presentAppending(
      ready(issues(0, 20), { status: 'unreachable' }, { total: 23 }),
      5
    );
    expect(partial.loadMore).toBeUndefined();
    expect(partial.notices.partial).toEqual({ shown: 20, total: 23 });
  });

  it('shows an empty, complete list as no issues', () => {
    const model = presentAppending(ready([]), 5);
    expect(model.content).toEqual({ status: 'empty', incompleteChecks: false });
    expect(model.announce).toBe('No issues found');
  });

  it('draws the first page loading or failing as presentList does', () => {
    for (const listing of [
      { status: 'opening' },
      { status: 'loading', refresh: true },
      { status: 'loading', refresh: false },
      { status: 'failed', message: 'gone' },
      { status: 'unavailable', reason: 'paused' },
    ] as const) {
      expect(presentAppending(listing, 5)).toEqual(presentList(listing, 0, 5));
    }
  });
});

describe('presentLists', () => {
  /** Opened on `all` with 7 issues, then Security's first page asked for. */
  const opened = categoryListsTransition(initialCategoryLists, {
    type: 'delivered',
    filter: 'all',
    page: {
      issues: Array.from({ length: 7 }, (_, i) => issue(i)),
      checks: [],
      next_cursor: null,
    },
    dropped: 0,
    canFetch: true,
  })!.state;
  const run = (state: CategoryLists, event: 'select' | 'refresh') =>
    categoryListsTransition(
      state,
      event === 'select'
        ? { type: 'select', filter: 'security' }
        : { type: 'refresh' }
    )!.state;

  it('draws the list shown: one view page in fit, every loaded row in fill', () => {
    expect(presentLists(opened, 'fit', 1, 5)).toEqual(
      presentList(issuesOf(opened), 1, 5)
    );
    expect(presentLists(opened, 'fill', 1, 3)).toEqual(
      presentAppending(issuesOf(opened), 5)
    );
  });

  it("is refreshing while a refresh reloads, not on a category's first load", () => {
    const selected = run(opened, 'select');
    expect(presentLists(selected, 'fill', 0, 5).refreshing).toBe(false);
    expect(presentLists(run(opened, 'refresh'), 'fill', 0, 5).refreshing).toBe(
      true
    );
    // A refresh while that first load is on its way makes it the reload.
    expect(
      presentLists(run(selected, 'refresh'), 'fill', 0, 5).refreshing
    ).toBe(true);
  });

  it('is refreshing while a refresh replaces an opening that gave no list', () => {
    const unavailable = categoryListsTransition(initialCategoryLists, {
      type: 'openFailed',
      filter: 'all',
      reason: 'Project not found',
    })!.state;
    expect(presentLists(unavailable, 'fit', 0, 5).refreshing).toBe(false);
    expect(
      presentLists(run(unavailable, 'refresh'), 'fit', 0, 5).refreshing
    ).toBe(true);
  });
});

/** The listing shown in `state`. */
function issuesOf(state: CategoryLists) {
  return state.lists[state.active]!.listing;
}

describe('rangeLabel', () => {
  it.each([
    [0, 5, 23, '1–5 of 23'],
    [5, 5, undefined, '6–10'],
    [20, 1, 21, '21 of 21'],
  ] as const)('from %i, %i rows of %s', (start, count, total, expected) => {
    expect(rangeLabel(start, count, total)).toBe(expected);
  });
});
