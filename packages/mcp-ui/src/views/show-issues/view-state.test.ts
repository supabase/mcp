import type { IssueSummary } from '@supabase/mcp-server-supabase/show-issues';
import { describe, expect, it } from 'vitest';
import type { Handoff } from './handoff';
import {
  type IssueType,
  issueKey,
  type ParsedIssuesPage,
} from './issues-schema';
import { emptySelection } from './selection';
import {
  type Frame,
  initialViewState,
  type ViewEvent,
  type ViewState,
  viewTransition,
} from './view-state';

const issue: IssueSummary = {
  id: 'rls_disabled_in_public',
  category: 'security',
  title: 'RLS disabled in public',
  severity: 'critical',
  affected_count: 3,
};

/** Runs events in order; a refused one throws. */
function run(state: ViewState, ...events: ViewEvent[]) {
  let effects: unknown[] = [];
  for (const event of events) {
    const next = viewTransition(state, event);
    if (!next) throw new Error(`${event.type} not allowed`);
    state = next.state;
    effects = next.effects ?? [];
  }
  return { state, effects };
}

const active = (state: ViewState) => {
  if (state.status !== 'active') throw new Error('retired');
  return state;
};

const toggle: ViewEvent = { type: 'toggled', issue };

const FIT: Frame = { layout: 'fit', pageSize: 5 };
const FILL: Frame = { layout: 'fill', pageSize: 5 };
const filling: ViewState = { ...initialViewState, frame: FILL };

/** The opening result: `page`, for the type it was cut for. */
const deliver = (
  page: ParsedIssuesPage,
  filter: IssueType = 'all'
): ViewEvent => ({
  type: 'list',
  event: { type: 'delivered', filter, page, dropped: 0, canFetch: true },
});

/** Issues 1 to `count`. */
const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    ...issue,
    id: `check_${index + 1}`,
  }));

/** One issue selected, with the handoff in `handoff`. */
const selectedWith = (handoff: Handoff): ViewState => ({
  ...active(run(initialViewState, toggle).state),
  handoff,
});
const BAR = { from: 'selection_bar' } as const;
const sending = selectedWith({ status: 'sending', ...BAR });

describe('view state', () => {
  it('runs the list machine and passes its effects on', () => {
    const { state, effects } = run(
      initialViewState,
      deliver({ issues: [issue], checks: [], next_cursor: null }),
      { type: 'list', event: { type: 'refresh' } }
    );
    expect(active(state).list.lists.all?.listing).toEqual({
      status: 'loading',
      refresh: true,
    });
    expect(effects).toEqual([
      {
        type: 'fetchPage',
        filter: 'all',
        request: { id: 1, cursor: null },
      },
    ]);
  });

  it('refuses a refresh while the view opens, so the opening result still lands', () => {
    expect(
      viewTransition(initialViewState, {
        type: 'list',
        event: { type: 'refresh' },
      })
    ).toBeNull();
    const { state } = run(
      initialViewState,
      deliver({ issues: [issue], checks: [], next_cursor: null })
    );
    expect(active(state).list.lists.all?.listing).toMatchObject({
      status: 'ready',
      items: [issue],
    });
  });

  it('refuses what the list machine refuses', () => {
    expect(
      viewTransition(initialViewState, {
        type: 'list',
        event: { type: 'more' },
      })
    ).toBeNull();
  });

  describe('selection', () => {
    it('shares every change with the model', () => {
      const once = run(initialViewState, toggle);
      const { selection } = active(once.state);
      expect(selection.has(issueKey(issue))).toBe(true);
      expect(once.effects).toEqual([
        { type: 'trackIssueToggle', issue, selected: true, selectedCount: 1 },
        { type: 'shareSelection', selection },
      ]);

      const twice = run(once.state, toggle);
      expect(active(twice.state).selection.size).toBe(0);
      expect(twice.effects).toEqual([
        { type: 'trackIssueToggle', issue, selected: false, selectedCount: 0 },
        { type: 'shareSelection', selection: active(twice.state).selection },
      ]);

      const cleared = run(once.state, { type: 'cleared' });
      expect(active(cleared.state).selection).toBe(emptySelection);
      expect(cleared.effects).toEqual([
        { type: 'shareSelection', selection: emptySelection },
      ]);
    });

    it('shares the filter shown in fill layout, which has a filter', () => {
      expect(run(filling, toggle).effects).toEqual([
        { type: 'trackIssueToggle', issue, selected: true, selectedCount: 1 },
        {
          type: 'shareSelection',
          selection: new Map([[issueKey(issue), issue]]),
          filter: 'all',
        },
      ]);
    });

    it('shares nothing when clearing an empty selection', () => {
      expect(viewTransition(initialViewState, { type: 'cleared' })).toBeNull();
    });

    describe('back in fit from fill', () => {
      const perf: IssueSummary = {
        ...issue,
        id: 'unindexed_foreign_keys',
        category: 'performance',
        title: 'Unindexed foreign keys',
      };
      const backInFit: ViewEvent = { type: 'reframed', frame: FIT };
      /** Opened on `type` in fill, with `issue` and `perf` selected. */
      const openedOn = (type: IssueType) =>
        run(
          filling,
          toggle,
          { type: 'toggled', issue: perf },
          deliver({ issues: [issue], checks: [], next_cursor: null }, type)
        ).state;

      it('goes back to the opened filter, keeping its issues, and shares them without a filter', () => {
        const filtered = run(openedOn('all'), {
          type: 'list',
          event: { type: 'select', filter: 'performance' },
        }).state;
        const { state, effects } = run(filtered, backInFit);
        expect(active(state).list.active).toBe('all');
        expect([...active(state).selection.values()]).toEqual([issue, perf]);
        expect(effects).toEqual([
          { type: 'shareSelection', selection: active(state).selection },
        ]);
      });

      it('drops the selected issues the opened filter has not, even when it is shown', () => {
        const { state, effects } = run(openedOn('security'), backInFit);
        expect(active(state).list.active).toBe('security');
        expect([...active(state).selection.values()]).toEqual([issue]);
        expect(effects).toEqual([
          {
            type: 'shareSelection',
            selection: new Map([[issueKey(issue), issue]]),
          },
        ]);
      });

      it('shares nothing on the opened filter with nothing to drop', () => {
        const { state, effects } = run(openedOn('all'), backInFit);
        expect(active(state).frame).toEqual(FIT);
        expect(active(state).list.active).toBe('all');
        expect(effects).toEqual([]);
      });

      it('keeps the filter shown on the way back to fill', () => {
        const fit = run(openedOn('security'), backInFit).state;
        const { state, effects } = run(fit, { type: 'reframed', frame: FILL });
        expect(active(state).list.active).toBe('security');
        expect(effects).toEqual([]);
      });
    });
  });

  describe('handoff', () => {
    it.each<[string, Handoff]>([
      ['idle', { status: 'idle' }],
      ['handed', { status: 'handed', ...BAR }],
      ['failed', { status: 'failed', message: 'x', ...BAR }],
    ])('sends the selected issues from %s', (_, handoff) => {
      const { state, effects } = run(selectedWith(handoff), {
        type: 'review',
      });
      expect(active(state).handoff).toEqual({ status: 'sending', ...BAR });
      expect(effects).toEqual([
        { type: 'sendMessage', issues: [issue], origin: BAR },
      ]);
    });

    it('sends nothing with nothing selected', () => {
      expect(viewTransition(initialViewState, { type: 'review' })).toBeNull();
    });

    it('sends one message at a time', () => {
      expect(viewTransition(sending, { type: 'review' })).toBeNull();
    });

    it('clears and shares the selection once the message is handed over', () => {
      const { state, effects } = run(sending, { type: 'sent' });
      expect(active(state).handoff).toEqual({ status: 'handed', ...BAR });
      expect(active(state).selection).toBe(emptySelection);
      expect(effects).toEqual([
        { type: 'shareSelection', selection: emptySelection },
      ]);
    });

    it('freezes the selection while sending, so the ack clears only what was sent', () => {
      const other: IssueSummary = { ...issue, id: 'unindexed_foreign_keys' };
      expect(
        viewTransition(sending, { type: 'toggled', issue: other })
      ).toBeNull();
      expect(viewTransition(sending, toggle)).toBeNull();
      expect(viewTransition(sending, { type: 'cleared' })).toBeNull();

      const { state } = run(sending, { type: 'sent' });
      expect(active(state).selection).toBe(emptySelection);
      // Selecting works again once the send has settled.
      expect(
        active(run(state, { type: 'toggled', issue: other }).state).selection
          .size
      ).toBe(1);
    });

    it('keeps the selection when the send fails', () => {
      const { state, effects } = run(sending, {
        type: 'sendFailed',
        message: 'Too long',
      });
      expect(active(state).handoff).toEqual({
        status: 'failed',
        message: 'Too long',
        ...BAR,
      });
      expect(active(state).selection.has(issueKey(issue))).toBe(true);
      expect(effects).toEqual([]);
    });

    describe('one issue from its detail', () => {
      const other: IssueSummary = { ...issue, id: 'unindexed_foreign_keys' };
      const DETAIL = { from: 'detail', issue: issueKey(other) } as const;

      it('sends that issue alone, whatever is selected', () => {
        const { state, effects } = run(selectedWith({ status: 'idle' }), {
          type: 'reviewIssue',
          issue: other,
        });
        expect(active(state).handoff).toEqual({ status: 'sending', ...DETAIL });
        expect(effects).toEqual([
          { type: 'sendMessage', issues: [other], origin: DETAIL },
        ]);
      });

      it('sends with nothing selected, but not while another send is on its way', () => {
        expect(
          viewTransition(initialViewState, { type: 'reviewIssue', issue })
        ).not.toBeNull();
        expect(
          viewTransition(sending, { type: 'reviewIssue', issue: other })
        ).toBeNull();
      });

      it('keeps the selection once the message is handed over', () => {
        const { state, effects } = run(
          selectedWith({ status: 'idle' }),
          { type: 'reviewIssue', issue: other },
          { type: 'sent' }
        );
        expect(active(state).handoff).toEqual({ status: 'handed', ...DETAIL });
        expect(active(state).selection.has(issueKey(issue))).toBe(true);
        expect(effects).toEqual([]);
      });
    });

    it('ignores results when nothing is sending', () => {
      const idle = initialViewState;
      expect(viewTransition(idle, { type: 'sent' })).toBeNull();
      expect(
        viewTransition(idle, { type: 'sendFailed', message: 'x' })
      ).toBeNull();
    });
  });

  describe('detail', () => {
    const open: ViewEvent = { type: 'detail', event: { type: 'open', issue } };

    it('runs the detail machine and passes its effects on, sharing nothing with the model', () => {
      const { state, effects } = run(initialViewState, open);
      expect(active(state).detail.open).toBe(issue);
      expect(effects).toEqual([
        { type: 'trackDetailOpen', issue },
        { type: 'fetchIssue', issue, request: 1 },
      ]);
    });

    it('stays open across a filter change, and closes on a refresh', () => {
      const delivered: ViewEvent = {
        type: 'list',
        event: {
          type: 'delivered',
          filter: 'all',
          page: { issues: [issue], checks: [], next_cursor: null },
          dropped: 0,
          canFetch: true,
        },
      };
      const opened = run(initialViewState, delivered, open).state;
      const filtered = run(opened, {
        type: 'list',
        event: { type: 'select', filter: 'performance' },
      }).state;
      expect(active(filtered).detail.open).toBe(issue);

      const refreshed = run(filtered, {
        type: 'list',
        event: { type: 'refresh' },
      }).state;
      expect(active(refreshed).detail.open).toBeUndefined();
      expect(active(refreshed).detail.loads.size).toBe(0);
    });

    it('closes back in fit, keeping the read, and stays closed back in fill', () => {
      const opened = run(filling, open).state;
      const fit = run(opened, { type: 'reframed', frame: FIT }).state;
      expect(active(fit).detail.open).toBeUndefined();
      expect(active(fit).detail.loads.size).toBe(1);

      const fill = run(fit, { type: 'reframed', frame: FILL }).state;
      expect(active(fill).detail.open).toBeUndefined();
    });

    it('stays open while the fill container changes size', () => {
      const opened = run(filling, open).state;
      const resized = run(opened, {
        type: 'reframed',
        frame: { layout: 'fill', pageSize: 3 },
      }).state;
      expect(active(resized).detail.open).toBe(issue);
    });
  });

  describe('frame', () => {
    it('refuses a frame that changes nothing', () => {
      expect(
        viewTransition(initialViewState, { type: 'reframed', frame: FIT })
      ).toBeNull();
    });
  });

  describe('fit paging', () => {
    /** Seven issues delivered, and more on the server after `c1`. */
    const seven = deliver({
      issues: numbered(7),
      checks: [],
      next_cursor: 'c1',
    });
    const fetchMore = {
      type: 'fetchPage',
      filter: 'all',
      request: { id: 1, cursor: 'c1' },
    };

    it('asks for the next server page when Next passes the loaded rows', () => {
      const delivered = run(initialViewState, seven);
      expect(delivered.effects).toEqual([]);

      const { state, effects } = run(delivered.state, {
        type: 'showPage',
        page: 1,
      });
      expect(active(state).page).toBe(1);
      expect(effects).toEqual([fetchMore]);
      expect(active(state).list.lists.all?.listing).toMatchObject({
        tail: { status: 'loading', cursor: 'c1' },
      });
    });

    it('asks at once when the opening page fills no view page', () => {
      const { effects } = run(
        initialViewState,
        deliver({ issues: numbered(3), checks: [], next_cursor: 'c1' })
      );
      expect(effects).toEqual([fetchMore]);
    });

    it('asks when a larger page size reaches past the loaded rows', () => {
      const small = { ...initialViewState, frame: { ...FIT, pageSize: 3 } };
      const second = run(small, seven, { type: 'showPage', page: 1 });
      expect(second.effects).toEqual([]);

      const { effects } = run(second.state, { type: 'reframed', frame: FIT });
      expect(effects).toEqual([fetchMore]);
    });

    it('asks back in fit for the page it kept', () => {
      const second = run(initialViewState, seven, {
        type: 'showPage',
        page: 1,
      }).state;
      const failed = run(second, {
        type: 'list',
        event: {
          type: 'pageFailed',
          filter: 'all',
          id: 1,
          message: 'Boom',
        },
      }).state;
      const filled = run(failed, { type: 'reframed', frame: FILL });
      const retried = run(filled.state, {
        type: 'list',
        event: { type: 'retry' },
      });
      const shortPage = run(retried.state, {
        type: 'list',
        event: {
          type: 'pageLoaded',
          filter: 'all',
          id: 2,
          page: { issues: [], checks: [], next_cursor: 'c2' },
          dropped: 0,
        },
      });
      // Fill asks only through "Load more".
      expect(shortPage.effects).toEqual([]);

      const { effects } = run(shortPage.state, {
        type: 'reframed',
        frame: FIT,
      });
      expect(effects).toEqual([
        {
          type: 'fetchPage',
          filter: 'all',
          request: { id: 3, cursor: 'c2' },
        },
      ]);
    });

    it('never asks in fill', () => {
      const { effects } = run(
        filling,
        deliver({ issues: numbered(3), checks: [], next_cursor: 'c1' }),
        { type: 'showPage', page: 4 }
      );
      expect(effects).toEqual([]);
    });

    it('does not ask again by itself after the next page failed', () => {
      const failed = run(
        initialViewState,
        seven,
        { type: 'showPage', page: 1 },
        {
          type: 'list',
          event: {
            type: 'pageFailed',
            filter: 'all',
            id: 1,
            message: 'Boom',
          },
        }
      ).state;
      const { effects } = run(
        failed,
        { type: 'showPage', page: 0 },
        { type: 'showPage', page: 1 }
      );
      expect(effects).toEqual([]);
    });

    it('starts again at the first page on a new filter or a refresh', () => {
      const second = run(filling, seven, { type: 'showPage', page: 1 }).state;
      const filtered = run(second, {
        type: 'list',
        event: { type: 'select', filter: 'security' },
      }).state;
      expect(active(filtered).page).toBe(0);

      const again = run(filtered, { type: 'showPage', page: 1 }).state;
      const refreshed = run(again, {
        type: 'list',
        event: { type: 'refresh' },
      }).state;
      expect(active(refreshed).page).toBe(0);
    });

    it('stays at the first page on Previous from it', () => {
      expect(
        viewTransition(initialViewState, { type: 'showPage', page: -1 })
      ).toBeNull();
    });
  });

  it('retires, dropping the list, the selection and the handoff, and clears the model context', () => {
    const { state, effects } = run(initialViewState, toggle, {
      type: 'retire',
    });
    expect(state).toEqual({ status: 'retired' });
    expect(effects).toEqual([{ type: 'clearModelContext' }]);
  });

  it('refuses every event once retired', () => {
    const retired: ViewState = { status: 'retired' };
    for (const event of [
      toggle,
      { type: 'cleared' },
      { type: 'list', event: { type: 'refresh' } },
      {
        type: 'list',
        event: {
          type: 'pageLoaded',
          filter: 'all',
          id: 1,
          page: { issues: [issue], checks: [], next_cursor: null },
          dropped: 0,
        },
      },
      { type: 'review' },
      { type: 'sent' },
      { type: 'retire' },
    ] satisfies ViewEvent[]) {
      expect(viewTransition(retired, event)).toBeNull();
    }
  });
});
