import { describe, expect, it } from 'vitest';
import {
  activeList,
  categoryListsTransition,
  type Event,
  initialCategoryLists,
  type State,
  showOpened,
} from './category-lists';
import type {
  IssueCounts,
  IssueSummary,
  IssueType,
  ParsedIssuesPage,
} from './issues-schema';

const issue = (
  n: number,
  category: IssueSummary['category']
): IssueSummary => ({
  id: `check_${n}`,
  category,
  title: `Check ${n}`,
  severity: 'warning',
  affected_count: 1,
});

const page = (
  rows: IssueSummary[],
  next_cursor: string | null = null,
  counts?: IssueCounts
): ParsedIssuesPage => ({ issues: rows, checks: [], next_cursor, counts });

const COUNTS: IssueCounts = { all: 6, security: 3, performance: 2, health: 1 };

/** Runs events in order; a refused one throws, so no test skips one by accident. */
function run(state: State, ...events: Event[]) {
  let effects: unknown[] = [];
  for (const event of events) {
    const next = categoryListsTransition(state, event);
    if (!next) throw new Error(`${event.type} not allowed`);
    state = next.state;
    effects = next.effects ?? [];
  }
  return { state, effects };
}

const opened = (filter: IssueType = 'all'): Event => ({
  type: 'delivered',
  filter,
  page: page([issue(1, 'security')], 'all-c1', COUNTS),
  dropped: 0,
  canFetch: true,
});
const select = (filter: IssueType): Event => ({ type: 'select', filter });
const loaded = (filter: IssueType, id: number, p: ParsedIssuesPage): Event => ({
  type: 'pageLoaded',
  filter,
  id,
  page: p,
  dropped: 0,
});
const failed = (filter: IssueType, id: number, message = 'down'): Event => ({
  type: 'pageFailed',
  filter,
  id,
  message,
});

const items = (state: State, filter: IssueType) => {
  const listing = state.lists[filter]?.listing;
  return listing?.status === 'ready'
    ? listing.items.map((item) => item.id)
    : listing?.status;
};

/** Opened on `all`, then Security selected and its first page (request 1) in. */
const withSecurity = run(
  initialCategoryLists,
  opened(),
  select('security'),
  loaded('security', 1, page([issue(2, 'security')], 'sec-c1'))
).state;

describe('category lists', () => {
  it('files the opening list under the type it was cut for, with its counts', () => {
    const { state, effects } = run(initialCategoryLists, opened('performance'));
    expect(state.active).toBe('performance');
    expect(state.opened).toBe('performance');
    expect(Object.keys(state.lists)).toEqual(['performance']);
    expect(items(state, 'performance')).toEqual(['check_1']);
    expect(state.counts).toEqual(COUNTS);
    expect(effects).toEqual([]);
  });

  it('loads the first page of a category not loaded yet, and says it was not cached', () => {
    const { state, effects } = run(
      initialCategoryLists,
      opened(),
      select('health')
    );
    expect(state.active).toBe('health');
    expect(activeList(state).listing).toEqual({ status: 'loading' });
    expect(effects).toEqual([
      { type: 'filterChanged', filter: 'health', cached: false },
      {
        type: 'fetchPage',
        filter: 'health',
        request: { id: 1, cursor: null },
      },
    ]);
  });

  it('shows a category loaded before at once, with no request', () => {
    const { state, effects } = run(
      withSecurity,
      select('all'),
      select('security')
    );
    expect(state.active).toBe('security');
    expect(items(state, 'security')).toEqual(['check_2']);
    expect(effects).toEqual([
      { type: 'filterChanged', filter: 'security', cached: true },
    ]);
  });

  it('refuses the filter shown, and any filter before the opening result', () => {
    const open = run(initialCategoryLists, opened()).state;
    expect(categoryListsTransition(open, select('all'))).toBeNull();
    expect(
      categoryListsTransition(initialCategoryLists, select('security'))
    ).toBeNull();
  });

  it('sends no second request for a category whose first page is on its way', () => {
    const loading = run(initialCategoryLists, opened(), select('health')).state;
    const { state, effects } = run(loading, select('all'), select('health'));
    expect(effects).toEqual([
      { type: 'filterChanged', filter: 'health', cached: true },
    ]);
    // The answer to the first request still lands.
    const { state: landed } = run(
      state,
      loaded('health', 1, page([issue(3, 'health')]))
    );
    expect(items(landed, 'health')).toEqual(['check_3']);
  });

  it('files a late answer in its own list and leaves the one shown alone', () => {
    const loading = run(initialCategoryLists, opened(), select('health')).state;
    const shown = run(loading, select('all')).state;
    const { state } = run(
      shown,
      loaded('health', 1, page([issue(3, 'health')]))
    );
    expect(state.active).toBe('all');
    expect(items(state, 'all')).toEqual(['check_1']);
    expect(items(state, 'health')).toEqual(['check_3']);
  });

  it('files a late failure in its own list', () => {
    const loading = run(initialCategoryLists, opened(), select('health')).state;
    const { state } = run(loading, select('all'), failed('health', 1));
    expect(items(state, 'all')).toEqual(['check_1']);
    expect(state.lists.health?.listing).toEqual({
      status: 'failed',
      message: 'down',
    });
  });

  it("appends to the list shown, with that list's cursor, and keeps it across a switch", () => {
    const more = run(withSecurity, { type: 'more' });
    expect(more.effects).toEqual([
      {
        type: 'fetchPage',
        filter: 'security',
        request: { id: 2, cursor: 'sec-c1' },
      },
    ]);
    // Away and back while it loads: no new request, and the answer lands.
    const back = run(more.state, select('all'), select('security'));
    expect(back.effects).toEqual([
      { type: 'filterChanged', filter: 'security', cached: true },
    ]);
    const { state } = run(
      back.state,
      loaded('security', 2, page([issue(4, 'security')]))
    );
    expect(items(state, 'security')).toEqual(['check_2', 'check_4']);
    expect(items(state, 'all')).toEqual(['check_1']);
    // The other list's cursor is its own.
    const all = run(state, select('all'), { type: 'more' });
    expect(all.effects).toEqual([
      {
        type: 'fetchPage',
        filter: 'all',
        request: { id: 3, cursor: 'all-c1' },
      },
    ]);
  });

  it('takes counts from a first page only, and keeps them past a cursor page', () => {
    const fresh: IssueCounts = {
      all: 7,
      security: 4,
      performance: 2,
      health: 1,
    };
    const { state } = run(
      withSecurity,
      { type: 'more' },
      loaded('security', 2, page([issue(4, 'security')]))
    );
    expect(state.counts).toEqual(COUNTS);
    const { state: later } = run(
      state,
      select('health'),
      loaded('health', 3, page([], null, fresh))
    );
    expect(later.counts).toEqual(fresh);
  });

  describe('showOpened', () => {
    it('shows the opened list again at once, with no request and no filter change', () => {
      const { state, effects } = showOpened(withSecurity)!;
      expect(state.active).toBe('all');
      expect(items(state, 'all')).toEqual(['check_1']);
      expect(items(state, 'security')).toEqual(['check_2']);
      expect(effects).toBeUndefined();
    });

    it('refuses while the opened list is shown, and before the opening result', () => {
      const open = run(initialCategoryLists, opened('health')).state;
      expect(showOpened(open)).toBeNull();
      expect(showOpened(initialCategoryLists)).toBeNull();
    });

    it('loads the opened list again when a refresh dropped it', () => {
      const refreshed = run(
        withSecurity,
        { type: 'refresh' },
        loaded('security', 2, page([issue(2, 'security')], null, COUNTS))
      ).state;
      const { state, effects } = showOpened(refreshed)!;
      expect(state.active).toBe('all');
      expect(activeList(state).listing).toEqual({ status: 'loading' });
      expect(effects).toEqual([
        {
          type: 'fetchPage',
          filter: 'all',
          request: { id: 3, cursor: null },
        },
      ]);
    });

    it("goes back to the scope's type after a refresh replaced an opening that gave no list", () => {
      const reopened = run(
        initialCategoryLists,
        { type: 'openFailed', filter: 'all', reason: 'Project not found' },
        { type: 'refresh', filter: 'security' },
        loaded('security', 1, page([issue(2, 'security')], null, COUNTS)),
        select('performance')
      ).state;
      const { state } = showOpened(reopened)!;
      expect(state.active).toBe('security');
      expect(items(state, 'security')).toEqual(['check_2']);
    });
  });

  describe('refresh', () => {
    it('reloads the list shown, and drops the others and the counts', () => {
      const { state, effects } = run(withSecurity, { type: 'refresh' });
      expect(Object.keys(state.lists)).toEqual(['security']);
      expect(activeList(state).listing).toEqual({ status: 'loading' });
      expect(state.counts).toBeUndefined();
      expect(effects).toEqual([
        {
          type: 'fetchPage',
          filter: 'security',
          request: { id: 2, cursor: null },
        },
      ]);
      // Its first page brings the counts back.
      const { state: reloaded } = run(
        state,
        loaded('security', 2, page([issue(2, 'security')], null, COUNTS))
      );
      expect(reloaded.counts).toEqual(COUNTS);
    });

    it('ignores answers to requests made before it', () => {
      // Health's first page and Security's next page are in flight.
      const inFlight = run(withSecurity, select('health'), select('security'), {
        type: 'more',
      }).state;
      const refreshed = run(inFlight, { type: 'refresh' }).state;
      // Health was dropped: its answer finds no list.
      expect(
        categoryListsTransition(
          refreshed,
          loaded('health', 2, page([issue(3, 'health')], null, COUNTS))
        )
      ).toBeNull();
      // Security's next page was overtaken by the refresh.
      expect(
        categoryListsTransition(
          refreshed,
          loaded('security', 3, page([issue(4, 'security')]))
        )
      ).toBeNull();
      // Health, loaded again, asks with a new id and takes only that answer.
      const again = run(refreshed, select('health'));
      expect(again.effects).toContainEqual({
        type: 'fetchPage',
        filter: 'health',
        request: { id: 5, cursor: null },
      });
      expect(
        categoryListsTransition(
          again.state,
          loaded('health', 2, page([issue(3, 'health')]))
        )
      ).toBeNull();
      expect(again.state.counts).toBeUndefined();
    });

    it("drops the other lists while the shown list's first page loads, without asking for it twice", () => {
      const loading = run(withSecurity, select('health')).state;
      const { state, effects } = run(loading, { type: 'refresh' });
      expect(effects).toEqual([]);
      expect(Object.keys(state.lists)).toEqual(['health']);
      expect(state.counts).toBeUndefined();
      const { state: landed } = run(
        state,
        loaded('health', 2, page([issue(3, 'health')], null, COUNTS))
      );
      expect(items(landed, 'health')).toEqual(['check_3']);
      expect(landed.counts).toEqual(COUNTS);
    });

    it('spends no id when it makes no request, and the list shown keeps waiting for its own', () => {
      // Health's first page (request 2) is on its way.
      const loading = run(withSecurity, select('health')).state;
      const { state } = run(loading, { type: 'refresh' });
      expect(state.lastIssuedId).toBe(2);
      expect(state.lists.health?.awaiting).toBe(2);
      // The next request takes the next id, and Health still takes request 2.
      const again = run(state, select('security'));
      expect(again.effects).toContainEqual({
        type: 'fetchPage',
        filter: 'security',
        request: { id: 3, cursor: null },
      });
      const { state: landed } = run(
        again.state,
        loaded('health', 2, page([issue(3, 'health')]))
      );
      expect(items(landed, 'health')).toEqual(['check_3']);
    });

    it('changes nothing while the first page loads and there is nothing else to drop', () => {
      const refreshed = run(initialCategoryLists, opened(), {
        type: 'refresh',
      }).state;
      expect(
        categoryListsTransition(refreshed, { type: 'refresh' })
      ).toBeNull();
    });

    it("reloads the scope's type after an opening that gave no list", () => {
      const failedOpen = run(initialCategoryLists, {
        type: 'openFailed',
        filter: 'all',
        reason: 'Project not found',
      }).state;
      const { state, effects } = run(failedOpen, {
        type: 'refresh',
        filter: 'security',
      });
      expect(state.active).toBe('security');
      expect(Object.keys(state.lists)).toEqual(['security']);
      expect(effects).toEqual([
        {
          type: 'fetchPage',
          filter: 'security',
          request: { id: 1, cursor: null },
        },
      ]);
    });
  });
});
