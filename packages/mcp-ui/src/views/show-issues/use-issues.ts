/**
 * The issues view's wiring: runs the view's state machine (the list, the
 * selection, the handoff, the issue detail and the page shown, until a newer
 * view retires this one), feeds it the host's layout as it changes, performs
 * its effects (server calls, messages and model context), and presents the
 * list for the components (`presentLists`). The only
 * place in the view that catches errors: each failure becomes an event, and
 * the machine keeps the message in state for the components to draw.
 */
import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import type {
  IssueCounts,
  IssueSummary,
} from '@supabase/mcp-server-supabase/show-issues';
import { useEffect, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { ToolCallError } from '../../shared/call-tool';
import { layoutOf } from '../../shared/use-display-mode';
import { useMachine } from '../../shared/use-machine';
import type { McpView } from '../../shared/use-mcp-view';
import { useSupersession } from '../../shared/use-supersession';
import {
  activeList,
  filterOptions,
  knownCount,
  listingCount,
} from './category-lists';
import {
  type Handoff,
  handoffFailure,
  type ReviewAction,
  SEND_FAILED_MESSAGE,
} from './handoff';
import {
  type DetailLoad,
  type Event as DetailEvent,
  detailFailure,
  openLoad,
} from './issue-detail';
import { fetchIssue, fetchIssuesPage } from './issues-client';
import { type Event, type PageRequest, pageSizeFor } from './issues-list';
import { type IssueType, issueKey } from './issues-schema';
import { type ListModel, presentLists } from './list-model';
import { openingOf, promptContextOf } from './opening';
import { reviewIssuesPrompt } from './prompts';
import {
  CANNOT_RELOAD_MESSAGE,
  noChecksRead,
  type Reload,
} from './refresh-tool';
import { type Selection, selectionContext } from './selection';
import {
  type IssuesEvents,
  type RefreshTrigger,
  trackEffect,
} from './telemetry';
import {
  type Frame,
  initialViewState,
  type ViewEffect,
  type ViewEvent,
  type ViewState,
  viewTransition,
} from './view-state';

/** This view's name on the channel that retires older views. */
const VIEW_NAME = 'show-issues';

const NO_TOOL_CALLS_MESSAGE = "This host can't load more issues.";

const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** How `hostContext` frames the list: its layout, and fit's page size. */
const frameOf = (hostContext: McpUiHostContext | undefined): Frame => ({
  layout: layoutOf(hostContext),
  pageSize: pageSizeFor(hostContext?.containerDimensions),
});

/** How a page fetch ended, as the event the list machine gets. */
type PageOutcome = Extract<Event, { type: 'pageLoaded' | 'pageFailed' }>;

/** How an issue's full read ended, as the event the detail machine gets. */
type DetailAnswer =
  | Omit<Extract<DetailEvent, { type: 'loaded' }>, 'key' | 'request'>
  | Omit<Extract<DetailEvent, { type: 'failed' }>, 'key' | 'request'>;

/** What the host and the opening data let the view load from the server. */
export type ServerAccess =
  /** The host can call tools, and the view knows what to ask for. */
  | {
      kind: 'tools';
      /** Reloads from the first page: the way out of any failed load. */
      refresh: () => void;
      /**
       * Refreshes as the button does, and settles once the first page is
       * in, with the counts before and after (for `refresh_issues_view`).
       */
      reload: Reload;
    }
  /**
   * It can't, or the opening data is too old to say what to ask for: the
   * delivered issues are all the view will have (see the list's
   * `notices.partial`), and `refresh_issues_view` says to open a new view.
   */
  | { kind: 'delivered' };

/** Selecting issues for the assistant, on a host that can take a selection. */
export type Selecting = {
  selection: Selection;
  toggle: (issue: IssueSummary) => void;
  clear: () => void;
  /** How the selected issues reach the assistant on this host. */
  review: ReviewAction;
  /** The selection can't change: a review is being sent. */
  frozen: boolean;
};

/**
 * The issue detail (fill layout), on a host that can load it: the issue
 * open, and the actions on it.
 */
export type Detailing = {
  /** The issue open, as its row has it, and how its full read is going. */
  shown?: { issue: IssueSummary; load: DetailLoad };
  /** Opens `issue`'s detail, reading it unless its read is in. */
  show: (issue: IssueSummary) => void;
  close: () => void;
  /** Reads the open issue again, after its read failed. */
  retry: () => void;
  /**
   * "Review this issue": how the last hand-off went, and sending the
   * follow-up prompt for `issue` alone. Absent on a host that can't take
   * messages from the view.
   */
  review?: { handoff: Handoff; send: (issue: IssueSummary) => void };
};

/** The category filter (fill layout), on a host that can load each list. */
export type Filtering = {
  /** The filter shown. */
  active: IssueType;
  /** The filters to offer: `health` only where the server has it. */
  options: IssueType[];
  /**
   * Each category's issue count, from the opening result or the newest
   * refresh. Switching filter keeps them. Cleared by a refresh until its
   * first page is in.
   */
  counts?: IssueCounts;
  /** No counts yet, and the opening result or a refresh will bring them. */
  countsLoading: boolean;
  /** Nothing can be filtered until the opening result is in. */
  disabled: boolean;
  /** Shows the list for `filter`, loading its first page if it has none. */
  select: (filter: IssueType) => void;
};

export type ActiveIssuesView = {
  status: 'active';
  /**
   * The filter shown: the type the view opened with until it changes in
   * fill layout, and always that type in fit.
   */
  type: IssueType;
  /** The list as drawn. */
  list: ListModel;
  /** Move the visible page (fit layout). */
  previous: () => void;
  next: () => void;
  /**
   * Appends the next server page (fill layout, `list.loadMore`), and asks for
   * it again after it failed. Each settles once the page's answer is drawn,
   * with whether it was: `false` at once unless the list is in that state,
   * and `false` when the answer came too late (a refresh dropped the list).
   */
  loadMore: () => Promise<boolean>;
  retryMore: () => Promise<boolean>;
  /** Absent where the view can't load other lists (see `ServerAccess`). */
  filter?: Filtering;
  /** Absent in fit layout, and where the view can't call the server. */
  detail?: Detailing;
  /**
   * Absent on a host that can neither take a message from the view nor show
   * the assistant the selection: selecting would do nothing there, so the
   * rows have no checkboxes.
   */
  selecting?: Selecting;
  server: ServerAccess;
};

/**
 * A newer issues view of the same project has opened. This one does nothing
 * more and has nothing to show but a notice.
 */
export type RetiredIssuesView = { status: 'retired' };

export type IssuesView = ActiveIssuesView | RetiredIssuesView;

/**
 * State and actions for the issues view, from the `useMcpView` connection.
 * The type and project every page fetch asks for come from the opening data's
 * `paging` (see `openingOf`), never from the tool input. `onRestart` runs
 * when the list shown starts over from its top: another filter is chosen, or
 * a refresh starts (from Refresh or `refresh_issues_view`).
 */
export function useIssues(
  view: McpView<unknown, IssuesEvents>,
  { onRestart }: { onRestart?: () => void } = {}
): IssuesView {
  const {
    toolCall,
    app,
    input,
    hostContext,
    callTool,
    sendMessage,
    updateModelContext,
    track,
    snapshotTrack,
  } = view;

  // Read again only when the call's state or its input changes.
  const opening = useMemo(() => openingOf(toolCall, input), [toolCall, input]);
  /** What to page and refresh with, where the opening says. */
  const pageQueryScope =
    opening.status === 'opening' ? undefined : opening.pageQueryScope;
  const promptContext = promptContextOf(opening);

  /**
   * Reads one page of the issues of `type` from the server, as the event
   * for the list machine.
   */
  async function readPage(
    request: PageRequest,
    type: IssueType
  ): Promise<PageOutcome> {
    const { id } = request;
    if (!callTool || !pageQueryScope) {
      return { type: 'pageFailed', id, message: NO_TOOL_CALLS_MESSAGE };
    }
    try {
      const { page, dropped } = await fetchIssuesPage(callTool, {
        type,
        cursor: request.cursor,
        projectId: pageQueryScope.projectId,
        counts: request.counts,
      });
      return { type: 'pageLoaded', id, page, dropped };
    } catch (err) {
      return {
        type: 'pageFailed',
        id,
        message: errorMessage(err),
        code: err instanceof ToolCallError ? err.code : undefined,
      };
    }
  }

  /** Reads `issue` in full from the server, as the answer for the detail. */
  async function readIssue(issue: IssueSummary): Promise<DetailAnswer> {
    if (!callTool || !pageQueryScope) {
      return { type: 'failed', message: NO_TOOL_CALLS_MESSAGE, retry: false };
    }
    try {
      const loaded = await fetchIssue(callTool, {
        issue,
        projectId: pageQueryScope.projectId,
      });
      return { type: 'loaded', issue: loaded };
    } catch (err) {
      return { type: 'failed', ...detailFailure(err) };
    }
  }

  // Each list's newest page fetch: the one it awaits, while it awaits one
  // (a list awaits at most one request).
  const inflight = useRef(
    new Map<IssueType, Promise<PageOutcome | undefined>>()
  );

  /**
   * Builds the prompt for `issues` and sends it as the user. The prompt is
   * the same from the selection bar and from one issue's detail.
   */
  async function handOff(
    issues: IssueSummary[],
    send: (event: ViewEvent) => void
  ) {
    if (!sendMessage) {
      send({ type: 'sendFailed', message: SEND_FAILED_MESSAGE });
      return;
    }
    // The view instance and display mode as of the review, not newer ones
    // by the time it settles.
    const trackReview = snapshotTrack();
    const followup = (outcome: 'sent' | 'refused' | 'invalid') =>
      trackReview('mcp_app_followup_sent', {
        action: 'review_selected',
        outcome,
        selected_count: issues.length,
        lint_names: [...new Set(issues.map((issue) => issue.id))],
      });
    try {
      await sendMessage(reviewIssuesPrompt(promptContext, issues));
      followup('sent');
      send({ type: 'sent' });
    } catch (err) {
      const { outcome, message } = handoffFailure(err);
      followup(outcome);
      send({ type: 'sendFailed', message });
    }
  }

  const [state, send, current] = useMachine<ViewState, ViewEvent, ViewEffect>(
    viewTransition,
    // Framed by the host context as of the first render; each change after
    // it arrives as `reframed`.
    { ...initialViewState, frame: frameOf(hostContext) },
    (effect, send) => {
      switch (effect.type) {
        case 'fetchPage': {
          const { filter, request } = effect;
          // Nothing, when the machine refuses the result: it has retired,
          // or a refresh dropped the list it was for, or asked again. Drawn
          // at once (`flushSync`), so whoever waits on the fetch finds its
          // answer on the page: Load more moves focus by what it drew.
          const loading = readPage(request, filter).then((event) =>
            flushSync(() => send({ type: 'list', event: { ...event, filter } }))
              ? event
              : undefined
          );
          inflight.current.set(filter, loading);
          break;
        }
        case 'sendMessage':
          void handOff(effect.issues, send);
          break;
        case 'fetchIssue': {
          const { issue, request } = effect;
          const key = issueKey(issue);
          // Refused when the answer is stale: a newer read, or a refresh,
          // replaced the one it answers.
          void readIssue(issue).then((event) =>
            send({ type: 'detail', event: { ...event, key, request } })
          );
          break;
        }
        // Best effort: the selection is also in the Review message, and a
        // failed update has nothing the user could do about it.
        case 'shareSelection':
          updateModelContext?.(
            selectionContext(effect.selection, effect.filter)
          ).catch(() => {});
          break;
        case 'clearModelContext':
          updateModelContext?.({ content: [] }).catch(() => {});
          break;
        case 'trackFilterChange':
        case 'trackDetailOpen':
        case 'trackIssueToggle':
          trackEffect(track, effect);
          break;
      }
    }
  );

  /**
   * The page fetch the list shown awaits, if any, as of the machine's latest
   * state: the one the event just sent asked for, or the first page already
   * on its way.
   */
  const awaited = () => {
    const latest = current();
    if (latest.status !== 'active') return undefined;
    return activeList(latest.list).awaiting === undefined
      ? undefined
      : inflight.current.get(latest.list.active);
  };

  // The tool call that opened the view settles the opening listing. Sent
  // again on each new reading, which the machine refuses once it is settled.
  const canFetch = !!callTool && !!pageQueryScope;
  useEffect(() => {
    if (opening.status === 'delivered') {
      const { result, filter } = opening;
      send({
        type: 'list',
        event: {
          type: 'delivered',
          filter,
          page: result.data.page,
          dropped: result.dropped,
          canFetch,
        },
      });
    } else if (opening.status === 'failed') {
      send({
        type: 'list',
        event: {
          type: 'openFailed',
          filter: opening.filter,
          reason: opening.reason,
        },
      });
    }
  }, [opening, canFetch, send]);

  // The host context read on connect, then each change, in the same tick as
  // `hostContext` takes it. The SDK has merged a change into
  // `getHostContext()` before it tells listeners.
  useEffect(() => {
    if (!app) return;
    const reframe = () => {
      const next = app.getHostContext();
      if (next) send({ type: 'reframed', frame: frameOf(next) });
    };
    reframe();
    app.addEventListener('hostcontextchanged', reframe);
    return () => app.removeEventListener('hostcontextchanged', reframe);
  }, [app, send]);

  // A newer issues view of this project, in the same conversation where the
  // host says which, retires this one.
  const data = opening.status === 'delivered' ? opening.result.data : undefined;
  useSupersession({
    key: {
      view: VIEW_NAME,
      project: data?.opened?.project,
      scope: data?.conversation_scope,
    },
    at: data?.opened?.at,
    onSuperseded: () => send({ type: 'retire' }),
  });

  if (state.status === 'retired') return { status: 'retired' };

  const { layout, pageSize } = state.frame;
  const list = presentLists(state.list, layout, state.page, pageSize);
  const { listing } = activeList(state.list);

  // While the view opens, the type it was asked for, which the opening list
  // will be filed under.
  const active =
    listing.status === 'opening' ? opening.filter : state.list.active;

  /**
   * Reloads from the first page. Tracked once the refresh's fetch settles,
   * and not at all when a first-page load already in flight makes the
   * machine refuse the refresh, or when it is refused once the view retires.
   */
  const startOver = (trigger: RefreshTrigger) => {
    if (
      !send({
        type: 'list',
        event: { type: 'refresh', filter: pageQueryScope?.type },
      })
    ) {
      return undefined;
    }
    onRestart?.();
    // The reloaded list is the one shown now: its first page, the refresh's
    // fetch or the one already in flight.
    const loading = awaited();
    // The view instance and display mode as of the refresh, not newer ones
    // by the time it settles.
    const trackRefresh = snapshotTrack();
    void loading?.then((outcome) => {
      if (!outcome) return;
      // A page none of whose checks could be read fails the reload too.
      const loaded =
        outcome.type === 'pageLoaded' && !noChecksRead(outcome.page.checks);
      trackRefresh('mcp_app_view_refreshed', {
        trigger,
        outcome: loaded ? 'success' : 'error',
      });
    });
    return loading;
  };

  const reload: Reload = async () => {
    const before = listingCount(listing);
    // The refresh's fetch or, where the machine refused it, the first page
    // already in flight. Nothing while the view opens.
    const loading = startOver('agent') ?? awaited();
    if (!loading) throw new Error('The issues view did not reload.');
    const outcome = await loading;
    if (!outcome) throw new Error(CANNOT_RELOAD_MESSAGE);
    if (outcome.type === 'pageFailed') throw new Error(outcome.message);
    const { page } = outcome;
    return {
      before,
      after: knownCount(
        page.total,
        page.issues.length,
        page.next_cursor === null
      ),
      checks: page.checks,
    };
  };

  // While the view opens, Refresh shows but is disabled until the page
  // query scope is in.
  const server: ServerAccess =
    callTool && (pageQueryScope || opening.status === 'opening')
      ? { kind: 'tools', refresh: () => startOver('user'), reload }
      : { kind: 'delivered' };

  const review: ReviewAction | undefined = sendMessage
    ? {
        kind: 'message',
        handoff: state.handoff,
        review: () => send({ type: 'review' }),
      }
    : updateModelContext
      ? { kind: 'hint' }
      : undefined;

  // A filter needs a host that can load each list.
  const filter: Filtering | undefined =
    server.kind === 'tools'
      ? {
          active,
          options: filterOptions(state.list, active, hostContext),
          counts: state.list.counts,
          countsLoading:
            !state.list.counts &&
            (listing.status === 'opening' || list.refreshing),
          disabled: listing.status === 'opening',
          select: (filter) => {
            if (send({ type: 'list', event: { type: 'select', filter } })) {
              onRestart?.();
            }
          },
        }
      : undefined;

  /** Asks for the next page, and settles once its answer is drawn. */
  const append = async (event: { type: 'more' } | { type: 'retry' }) =>
    send({ type: 'list', event }) && (await awaited()) !== undefined;

  const detailEvent = (event: DetailEvent) => send({ type: 'detail', event });
  const shownLoad = openLoad(state.detail);
  // Only in fill, and only where each issue can be read.
  const detail: Detailing | undefined =
    layout === 'fill' && callTool && pageQueryScope
      ? {
          shown:
            state.detail.open && shownLoad
              ? { issue: state.detail.open, load: shownLoad }
              : undefined,
          show: (issue) => detailEvent({ type: 'open', issue }),
          close: () => detailEvent({ type: 'close' }),
          retry: () => detailEvent({ type: 'retry' }),
          review: sendMessage
            ? {
                handoff: state.handoff,
                send: (issue) => send({ type: 'reviewIssue', issue }),
              }
            : undefined,
        }
      : undefined;

  return {
    status: 'active',
    type: active,
    list,
    filter,
    detail,
    previous: () => send({ type: 'showPage', page: list.page - 1 }),
    next: () => send({ type: 'showPage', page: list.page + 1 }),
    loadMore: () => append({ type: 'more' }),
    retryMore: () => append({ type: 'retry' }),
    selecting: review && {
      selection: state.selection,
      toggle: (issue) => {
        send({ type: 'toggled', issue });
      },
      clear: () => send({ type: 'cleared' }),
      review,
      frozen: review.kind === 'message' && review.handoff.status === 'sending',
    },
    server,
  };
}
