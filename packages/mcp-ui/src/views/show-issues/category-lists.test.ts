import type { IssueCounts } from '@supabase/mcp-server-supabase/show-issues';
import { describe, expect, it } from 'vitest';
import {
  activeList,
  categoryListsTransition,
  type Event,
  filterOptions,
  healthOffered,
  initialCategoryLists,
  knownCount,
  listingCount,
  type State,
  showOpened,
} from './category-lists';
import type { Listing } from './issues-list';
import type {
  IssueCheck,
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

  it('loads the first page of a category not loaded yet, without counts, and says it was not cached', () => {
    const { state, effects } = run(
      initialCategoryLists,
      opened(),
      select('health')
    );
    expect(state.active).toBe('health');
    expect(activeList(state).listing).toEqual({
      status: 'loading',
      refresh: false,
    });
    expect(effects).toEqual([
      { type: 'trackFilterChange', filter: 'health', cached: false },
      {
        type: 'fetchPage',
        filter: 'health',
        request: { id: 1, cursor: null, counts: false },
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
      { type: 'trackFilterChange', filter: 'security', cached: true },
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
      { type: 'trackFilterChange', filter: 'health', cached: true },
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
      { type: 'trackFilterChange', filter: 'security', cached: true },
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

  it("keeps the counts past a cursor page and a category's first load, which bring none", () => {
    const { state } = run(
      withSecurity,
      { type: 'more' },
      loaded('security', 2, page([issue(4, 'security')])),
      select('health'),
      loaded('health', 3, page([issue(5, 'health')]))
    );
    expect(items(state, 'health')).toEqual(['check_5']);
    expect(state.counts).toEqual(COUNTS);
  });

  it('keeps the counts when a category fails to load', () => {
    const { state } = run(
      initialCategoryLists,
      opened(),
      select('health'),
      failed('health', 1)
    );
    expect(state.lists.health?.listing.status).toBe('failed');
    expect(state.counts).toEqual(COUNTS);
  });

  it("keeps the refresh's counts across a switch after it", () => {
    const fresh: IssueCounts = {
      all: 7,
      security: 4,
      performance: 2,
      health: 1,
    };
    const { state, effects } = run(
      withSecurity,
      { type: 'refresh' },
      loaded('security', 2, page([issue(2, 'security')], null, fresh)),
      select('performance')
    );
    expect(effects).toContainEqual({
      type: 'fetchPage',
      filter: 'performance',
      request: { id: 3, cursor: null, counts: false },
    });
    const { state: landed } = run(
      state,
      loaded('performance', 3, page([issue(3, 'performance')]))
    );
    expect(landed.counts).toEqual(fresh);
  });

  it('keeps a category that could not be counted so until a refresh counts it', () => {
    const unread: IssueCounts = { ...COUNTS, health: null };
    const open: Event = {
      type: 'delivered',
      filter: 'all',
      page: page([issue(1, 'security')], null, unread),
      dropped: 0,
      canFetch: true,
    };
    // Health's own first page reads fine, but brings no counts.
    const { state } = run(
      initialCategoryLists,
      open,
      select('health'),
      loaded('health', 1, page([issue(3, 'health')]))
    );
    expect(items(state, 'health')).toEqual(['check_3']);
    expect(state.counts?.health).toBeNull();
    const { state: refreshed } = run(
      state,
      { type: 'refresh' },
      loaded('health', 2, page([issue(3, 'health')], null, COUNTS))
    );
    expect(refreshed.counts).toEqual(COUNTS);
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
      // A first load again, not the refresh.
      expect(activeList(state).listing).toEqual({
        status: 'loading',
        refresh: false,
      });
      expect(effects).toEqual([
        {
          type: 'fetchPage',
          filter: 'all',
          request: { id: 3, cursor: null, counts: false },
        },
      ]);
      expect(state.counts).toEqual(COUNTS);
    });

    it("goes back to the page query scope's type after a refresh replaced an opening that gave no list", () => {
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
      expect(activeList(state).listing).toEqual({
        status: 'loading',
        refresh: true,
      });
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
        request: { id: 5, cursor: null, counts: false },
      });
      expect(
        categoryListsTransition(
          again.state,
          loaded('health', 2, page([issue(3, 'health')]))
        )
      ).toBeNull();
      expect(again.state.counts).toBeUndefined();
    });

    it("asks again for a category's first page on its way, which brings no counts, and drops the other lists", () => {
      // Health's first page (request 2) is on its way, without counts.
      const loading = run(withSecurity, select('health')).state;
      const { state, effects } = run(loading, { type: 'refresh' });
      expect(effects).toEqual([
        {
          type: 'fetchPage',
          filter: 'health',
          request: { id: 3, cursor: null },
        },
      ]);
      expect(Object.keys(state.lists)).toEqual(['health']);
      expect(activeList(state).listing).toEqual({
        status: 'loading',
        refresh: true,
      });
      expect(state.counts).toBeUndefined();
      // The first load's answer is overtaken; the refresh's brings counts.
      expect(
        categoryListsTransition(
          state,
          loaded('health', 2, page([issue(3, 'health')]))
        )
      ).toBeNull();
      const { state: landed } = run(
        state,
        loaded('health', 3, page([issue(3, 'health')], null, COUNTS))
      );
      expect(items(landed, 'health')).toEqual(['check_3']);
      expect(landed.counts).toEqual(COUNTS);
    });

    it('makes no request while the list shown reloads, which keeps waiting for its own', () => {
      // Security's refresh (request 2) is on its way; Health is loaded
      // meanwhile (request 3), and Security shown again.
      const reloading = run(
        withSecurity,
        { type: 'refresh' },
        select('health'),
        select('security')
      ).state;
      const { state, effects } = run(reloading, { type: 'refresh' });
      expect(effects).toEqual([]);
      expect(Object.keys(state.lists)).toEqual(['security']);
      expect(state.lists.security?.awaiting).toBe(2);
      // The next request takes a new id, and Security still takes request 2.
      const again = run(state, select('health'));
      expect(again.effects).toContainEqual({
        type: 'fetchPage',
        filter: 'health',
        request: { id: 5, cursor: null, counts: false },
      });
      const { state: landed } = run(
        again.state,
        loaded('security', 2, page([issue(2, 'security')], null, COUNTS))
      );
      expect(items(landed, 'security')).toEqual(['check_2']);
      expect(landed.counts).toEqual(COUNTS);
    });

    it('changes nothing while the first page loads and there is nothing else to drop', () => {
      const refreshed = run(initialCategoryLists, opened(), {
        type: 'refresh',
      }).state;
      expect(
        categoryListsTransition(refreshed, { type: 'refresh' })
      ).toBeNull();
    });

    it("reloads the page query scope's type after an opening that gave no list", () => {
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
      expect(activeList(state).listing).toEqual({
        status: 'loading',
        refresh: true,
      });
      expect(effects).toEqual([
        {
          type: 'fetchPage',
          filter: 'security',
          request: { id: 1, cursor: null },
        },
      ]);
    });

    it('is refused while the view opens, with nothing to drop', () => {
      expect(
        categoryListsTransition(initialCategoryLists, { type: 'refresh' })
      ).toBeNull();
    });
  });

  describe('request ids', () => {
    it('uses up the id an accepted event carried, whether or not the list asked with it', () => {
      // Security's refresh is request 2, Health's first page 3; the second
      // refresh, with Security still reloading, then asks for nothing.
      const reloading = run(
        withSecurity,
        { type: 'refresh' },
        select('health'),
        select('security')
      ).state;
      const refreshed = run(reloading, { type: 'refresh' }).state;
      expect(refreshed.lastIssuedId).toBe(4);
      expect(refreshed.lists.security?.awaiting).toBe(2);
    });
  });
});

describe('listingCount', () => {
  const ready = (
    total: number | undefined,
    tail: Extract<Listing, { status: 'ready' }>['tail']
  ): Listing => ({
    status: 'ready',
    items: [issue(1, 'security'), issue(2, 'security')],
    total,
    checks: [],
    dropped: 0,
    tail,
  });

  it('is the total, else the loaded rows once all are in, else unknown', () => {
    expect(listingCount(ready(23, { status: 'more', cursor: 'c1' }))).toBe(23);
    expect(listingCount(ready(undefined, { status: 'end' }))).toBe(2);
    expect(
      listingCount(ready(undefined, { status: 'more', cursor: 'c1' }))
    ).toBeUndefined();
    // More the host can't fetch: not all are in.
    expect(
      listingCount(ready(undefined, { status: 'unreachable' }))
    ).toBeUndefined();
    expect(listingCount({ status: 'loading', refresh: true })).toBeUndefined();
  });

  it('shares its rule with a page (`knownCount`)', () => {
    expect(knownCount(5, 2, false)).toBe(5);
    expect(knownCount(undefined, 2, true)).toBe(2);
    expect(knownCount(undefined, 2, false)).toBeUndefined();
  });
});

describe('the health filter', () => {
  const withChecks = (checks: IssueCheck[], counts?: IssueCounts) =>
    run(initialCategoryLists, {
      type: 'delivered',
      filter: 'all',
      page: { ...page([issue(1, 'security')], null, counts), checks },
      dropped: 0,
      canFetch: true,
    }).state;
  const schemaTypes = (types: unknown[]) =>
    ({
      toolInfo: {
        tool: {
          name: 'show_issues',
          inputSchema: {
            type: 'object',
            properties: { type: { type: 'string', enum: types } },
          },
        },
      },
    }) as never;

  it('is offered where the counts have it, and not where they leave it out', () => {
    const { health: _, ...noHealth } = COUNTS;
    expect(healthOffered(withChecks([], COUNTS), undefined)).toBe(true);
    expect(healthOffered(withChecks([], noHealth), undefined)).toBe(false);
  });

  it("is not offered, without counts, where a page's checks say it is unsupported", () => {
    const unsupported = withChecks([{ type: 'health', status: 'unsupported' }]);
    expect(healthOffered(unsupported, undefined)).toBe(false);
    const complete = withChecks([{ type: 'health', status: 'complete' }]);
    expect(healthOffered(complete, schemaTypes(['all']))).toBe(true);
  });

  it("follows the tool's input schema before anything else says, and is offered without one", () => {
    expect(
      healthOffered(initialCategoryLists, schemaTypes(['all', 'security']))
    ).toBe(false);
    expect(
      healthOffered(initialCategoryLists, schemaTypes(['all', 'health']))
    ).toBe(true);
    expect(healthOffered(initialCategoryLists, undefined)).toBe(true);
    expect(
      healthOffered(initialCategoryLists, { toolInfo: { tool: {} } } as never)
    ).toBe(true);
  });

  it('is left out of the filters only where it is not offered, and kept while shown', () => {
    const { health: _, ...noHealth } = COUNTS;
    const lists = withChecks([], noHealth);
    expect(filterOptions(lists, 'all', undefined)).toEqual([
      'all',
      'security',
      'performance',
    ]);
    expect(filterOptions(lists, 'health', undefined)).toEqual([
      'all',
      'security',
      'performance',
      'health',
    ]);
    expect(filterOptions(withChecks([], COUNTS), 'all', undefined)).toEqual([
      'all',
      'security',
      'performance',
      'health',
    ]);
  });
});
