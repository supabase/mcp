/**
 * The issues view's wiring: runs the view's state machine (the list, the
 * selection, the handoff, the issue detail and the page shown, until a newer
 * view retires this one), feeds it the host's layout as it changes, performs
 * its effects (server calls, messages and model context), and presents the
 * list for the components (`presentList`). The only
 * place in the view that catches errors: each failure becomes an event, and
 * the machine keeps the message in state for the components to draw.
 */
import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import { useEffect, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { ToolCallError } from '../../shared/call-tool';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import {
  EmptyMessageError,
  MessageTooLongError,
} from '../../shared/send-message';
import { type Layout, layoutOf } from '../../shared/use-display-mode';
import { useMachine } from '../../shared/use-machine';
import type { McpView } from '../../shared/use-mcp-view';
import { useSupersession } from '../../shared/use-supersession';
import { activeList, type State as CategoryLists } from './category-lists';
import type { HandoffOrigin, ReviewAction } from './handoff';
import {
  type DetailLoad,
  type Event as DetailEvent,
  openLoad,
} from './issue-detail';
import {
  fetchIssue,
  fetchIssuesPage,
  ISSUE_NOT_FOUND_CODE,
} from './issues-client';
import {
  type Event,
  type Listing,
  PAGE_SIZE,
  type PageRequest,
  pageSizeFor,
} from './issues-list';
import {
  type IssueCounts,
  type IssueSummary,
  type IssueType,
  type ParsedPromptContext,
  parseViewData,
} from './issues-schema';
import { type ListModel, presentAppending, presentList } from './list-model';
import { reviewIssuesPrompt } from './prompts';
import {
  CANNOT_RELOAD_MESSAGE,
  noChecksRead,
  type Reload,
} from './refresh-tool';
import {
  emptySelection,
  issueKey,
  type Selection,
  selectionContext,
} from './selection';
import type { IssuesEvents } from './telemetry';
import {
  type Frame,
  initialViewState,
  type ViewEffect,
  type ViewEvent,
  type ViewState,
  viewTransition,
} from './view-state';

const ISSUE_TYPES: readonly IssueType[] = [
  'all',
  'security',
  'performance',
  'health',
];

/** The `type` `show_issues` was called with; the server's default is `all`. */
function issueTypeOf(input: Record<string, unknown> | undefined) {
  const type = input?.type;
  return ISSUE_TYPES.find((known) => known === type) ?? 'all';
}

/** This view's name on the channel that retires older views. */
const VIEW_NAME = 'show-issues';

export const TOO_LONG_MESSAGE =
  'Too many issues selected for one message. Select fewer.';
/**
 * Why a hand-off failed, whatever the cause: the host refused the message,
 * the connection failed, or the host can't take messages at all.
 */
export const SEND_FAILED_MESSAGE = 'Could not send message to chat.';
const CANCELLED_MESSAGE = 'The request was cancelled.';
const NO_TOOL_CALLS_MESSAGE = "This host can't load more issues.";

/** The issue's detail when the server no longer reports the issue. */
export const ISSUE_GONE_MESSAGE =
  'This issue is no longer reported. It may have been fixed. Refresh to update the list.';
/** The issue's detail when its read fails, whatever the cause. */
export const DETAIL_FAILED_MESSAGE =
  "Details couldn't be loaded. Try again, or ask the assistant about this issue.";

const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** How `hostContext` frames the list: its layout, and fit's page size. */
const frameOf = (hostContext: McpUiHostContext | undefined): Frame => ({
  layout: layoutOf(hostContext),
  pageSize: pageSizeFor(hostContext?.containerDimensions),
});

/** What every page fetch asks for: the type, and `project_id` if any. */
type Scope = { type: IssueType; projectId?: string };

/** How a page fetch ended, as the event the list machine gets. */
type PageOutcome = Extract<Event, { type: 'pageLoaded' | 'pageFailed' }>;

/** How an issue's full read ended, as the event the detail machine gets. */
type DetailAnswer =
  | Omit<Extract<DetailEvent, { type: 'loaded' }>, 'key' | 'request'>
  | Omit<Extract<DetailEvent, { type: 'failed' }>, 'key' | 'request'>;

/**
 * The types the tool that opened the view takes, from its input schema, if
 * the host sent the tool's definition (`toolInfo`). A server without the
 * health check leaves `health` out.
 */
function toolInputTypes(hostContext: McpUiHostContext | undefined) {
  const properties: unknown =
    hostContext?.toolInfo?.tool.inputSchema.properties;
  if (typeof properties !== 'object' || properties === null) return undefined;
  const type: unknown = (properties as Record<string, unknown>).type;
  if (typeof type !== 'object' || type === null) return undefined;
  const values: unknown = (type as Record<string, unknown>).enum;
  return Array.isArray(values) ? values : undefined;
}

/**
 * Whether the server offers the health check, from the surest sign there is
 * so far: the counts, which leave out a category the platform doesn't offer;
 * else a loaded list's health check, `unsupported` there; else the opening
 * tool's input schema. With none of them, it is offered.
 */
function healthOffered(
  lists: CategoryLists,
  hostContext: McpUiHostContext | undefined
) {
  if (lists.counts) return lists.counts.health !== undefined;
  for (const { listing } of Object.values(lists.lists)) {
    if (listing.status !== 'ready') continue;
    const check = listing.checks.find((check) => check.type === 'health');
    if (check) return check.status !== 'unsupported';
  }
  return toolInputTypes(hostContext)?.includes('health') ?? true;
}

/**
 * The filters to offer: every type, but `health` only where the server
 * offers it, or while it is the one shown.
 */
export function filterOptions(
  lists: CategoryLists,
  active: IssueType,
  hostContext: McpUiHostContext | undefined
): IssueType[] {
  return ISSUE_TYPES.filter(
    (option) =>
      option !== 'health' ||
      active === 'health' ||
      healthOffered(lists, hostContext)
  );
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
  const list =
    layout === 'fill'
      ? presentAppending(listing, PAGE_SIZE)
      : presentList(listing, page, pageSize);
  // A category's first load, after a filter change, isn't a refresh.
  return list.refreshing && lists.reloaded !== lists.active
    ? { ...list, refreshing: false }
    : list;
}

/** The issues in a ready listing, if known: the total, or all are loaded. */
function listingCount(listing: Listing) {
  if (listing.status !== 'ready') return undefined;
  return (
    listing.total ??
    (listing.tail.status === 'end' ? listing.items.length : undefined)
  );
}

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
   * Sends the follow-up prompt for `issue` alone ("Review this issue").
   * Absent on a host that can't take messages from the view.
   */
  review?: (issue: IssueSummary) => void;
};

/** The category filter (fill layout), on a host that can load each list. */
export type Filtering = {
  /** The filter shown. */
  active: IssueType;
  /** The filters to offer: `health` only where the server has it. */
  options: IssueType[];
  /**
   * Each category's issue count, once a first page has brought them. Cleared
   * by a refresh until its first page is in.
   */
  counts?: IssueCounts;
  /** No counts yet, and the first page that may bring them is loading. */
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
 * `paging` (see `scope` below), never from the tool input. `onRestart` runs
 * when the list shown starts over from its top: another filter is chosen, or
 * a refresh starts (from Refresh or `refresh_issues_view`).
 */
export function useIssues(
  view: McpView<unknown, IssuesEvents>,
  { onRestart }: { onRestart?: () => void } = {}
): IssuesView {
  const {
    toolCall,
    input,
    inputText,
    hostContext,
    onHostContextChange,
    callTool,
    sendMessage,
    updateModelContext,
    track,
    snapshotTrack,
    currentDisplayMode,
  } = view;

  // Keyed on the data, not `toolCall`, which can be a new object each render.
  // A result without view data (`undefined`) is parsed too, so the user gets
  // `OUT_OF_STEP_MESSAGE`, not a view that loads forever.
  const ready = toolCall.status === 'ready';
  const raw = toolCall.status === 'ready' ? toolCall.data : undefined;
  const delivered = useMemo(() => {
    if (!ready) return undefined;
    try {
      return { result: parseViewData(raw) };
    } catch (err) {
      return { error: errorMessage(err) };
    }
  }, [ready, raw]);

  /** Why the tool call that opened the view gave no list, if it gave none. */
  const openFailure =
    toolCall.status === 'error'
      ? toolCall.message
      : toolCall.status === 'cancelled'
        ? (toolCall.reason ?? CANCELLED_MESSAGE)
        : delivered?.error;

  /**
   * What to page and refresh with: the opening data's `paging`. Data from an
   * older server has none, and then the view loads nothing more rather than
   * guess (a missing tool input looks like a project-scoped server). A call
   * that gave no data at all can only be retried with the arguments it was
   * called with, so only once the host has sent them.
   */
  const paging = delivered?.result?.data.paging;
  const scope: Scope | undefined = delivered?.result
    ? paging && { type: paging.type, projectId: paging.project_id ?? undefined }
    : openFailure !== undefined && input
      ? { type: issueTypeOf(input), projectId: inputText('project_id') }
      : undefined;

  /** The filter the opening list is for: the type it was asked for. */
  const openedFilter = scope?.type ?? issueTypeOf(input);

  const context: ParsedPromptContext | undefined =
    delivered?.result?.data.context ??
    (scope?.projectId ? { project: { id: scope.projectId } } : undefined);

  /**
   * Reads one page of the issues of `type` from the server, as the event
   * for the list machine.
   */
  async function readPage(
    request: PageRequest,
    type: IssueType
  ): Promise<PageOutcome> {
    const { id } = request;
    if (!callTool || !scope) {
      return { type: 'pageFailed', id, message: NO_TOOL_CALLS_MESSAGE };
    }
    try {
      const { page, dropped } = await fetchIssuesPage(callTool, {
        type,
        cursor: request.cursor,
        projectId: scope.projectId,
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
    if (!callTool || !scope) {
      return { type: 'failed', message: NO_TOOL_CALLS_MESSAGE, retry: false };
    }
    try {
      const loaded = await fetchIssue(callTool, {
        issue,
        projectId: scope.projectId,
      });
      return { type: 'loaded', issue: loaded };
    } catch (err) {
      if (err instanceof ToolCallError && err.code === ISSUE_NOT_FOUND_CODE) {
        return { type: 'failed', message: ISSUE_GONE_MESSAGE, retry: false };
      }
      return {
        type: 'failed',
        message: DETAIL_FAILED_MESSAGE,
        retry: true,
      };
    }
  }

  // Each list's first-page fetch in flight, if any, for a reload to wait on.
  const firstPages = useRef(
    new Map<IssueType, Promise<PageOutcome | undefined>>()
  );
  // The newest page fetch, which an event that asks for a page finds here
  // right after it is sent.
  const latestFetch = useRef<Promise<PageOutcome | undefined>>(undefined);
  // The selection as of the machine's last change, which a toggle reads
  // right after it is sent (the rendered state can be a step behind).
  const currentSelection = useRef<Selection>(emptySelection);

  /**
   * Builds the prompt for `issues` and sends it as the user. The prompt is
   * the same from the selection bar and from one issue's detail.
   */
  async function handOff(
    issues: IssueSummary[],
    origin: HandoffOrigin,
    send: (event: ViewEvent) => void
  ) {
    if (!sendMessage) {
      send({ type: 'sendFailed', message: SEND_FAILED_MESSAGE });
      return;
    }
    // The view instance and display mode as of the review, not newer ones
    // by the time it settles.
    const trackReview = snapshotTrack();
    const displayMode = currentDisplayMode();
    const followup = (outcome: 'sent' | 'refused' | 'invalid') =>
      trackReview('mcp_app_followup_sent', {
        action: 'review_selected',
        outcome,
        selected_count: issues.length,
        lint_names: [...new Set(issues.map((issue) => issue.id))],
        display_mode: displayMode,
      });
    try {
      await sendMessage(reviewIssuesPrompt(context, issues));
      followup('sent');
      send({ type: 'sent' });
    } catch (err) {
      followup(
        err instanceof MessageTooLongError || err instanceof EmptyMessageError
          ? 'invalid'
          : 'refused'
      );
      send({
        type: 'sendFailed',
        message:
          err instanceof MessageTooLongError
            ? TOO_LONG_MESSAGE
            : SEND_FAILED_MESSAGE,
      });
    }
  }

  const [state, send] = useMachine<ViewState, ViewEvent, ViewEffect>(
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
          latestFetch.current = loading;
          if (request.cursor === null) {
            const pending = firstPages.current;
            pending.set(filter, loading);
            void loading.then(() => {
              if (pending.get(filter) === loading) pending.delete(filter);
            });
          }
          break;
        }
        // The list was cached, or its first page was asked for.
        case 'filterChanged':
          track('mcp_app_filter_changed', {
            type: effect.filter,
            cached: effect.cached,
          });
          break;
        case 'sendMessage':
          void handOff(effect.issues, effect.origin, send);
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
        // Each open, its read cached or not: the user opened it either way.
        // The lint name goes through the allowlist; never the affected
        // objects.
        case 'detailOpened': {
          const { issue } = effect;
          track('mcp_app_issue_detail_opened', {
            lint_name: issue.id,
            category: issue.category,
            severity: issue.severity,
          });
          break;
        }
        // Best effort: the selection is also in the Review message, and a
        // failed update has nothing the user could do about it.
        case 'shareSelection':
          currentSelection.current = effect.selection;
          updateModelContext?.(
            selectionContext(effect.selection, effect.filter)
          ).catch(() => {});
          break;
        case 'clearModelContext':
          updateModelContext?.({ content: [] }).catch(() => {});
          break;
      }
    }
  );
  // The tool call that opened the view settles the opening listing.
  const canFetch = !!callTool && !!scope;
  useEffect(() => {
    const result = delivered?.result;
    if (result) {
      send({
        type: 'list',
        event: {
          type: 'delivered',
          filter: openedFilter,
          page: result.data.page,
          dropped: result.dropped,
          canFetch,
        },
      });
    } else if (openFailure !== undefined) {
      send({
        type: 'list',
        event: {
          type: 'openFailed',
          filter: openedFilter,
          reason: openFailure,
        },
      });
    }
  }, [delivered, openFailure, canFetch, openedFilter, send]);

  useEffect(
    () =>
      onHostContextChange((next) =>
        send({ type: 'reframed', frame: frameOf(next) })
      ),
    [onHostContextChange, send]
  );

  // A newer issues view of this project, in the same conversation where the
  // host says which, retires this one.
  const opened = delivered?.result?.data.opened;
  useSupersession({
    key: {
      view: VIEW_NAME,
      project: opened?.project,
      scope: delivered?.result?.data.conversation_scope,
    },
    at: opened?.at,
    onSuperseded: () => send({ type: 'retire' }),
  });

  if (state.status === 'retired') return { status: 'retired' };

  const { layout, pageSize } = state.frame;
  const list = presentLists(state.list, layout, state.page, pageSize);
  const { listing } = activeList(state.list);

  // While the view opens, the type it was asked for, which the opening list
  // will be filed under.
  const active =
    listing.status === 'opening' ? openedFilter : state.list.active;

  /**
   * Reloads from the first page. Tracked once the refresh's fetch settles,
   * and not at all when a first-page load already in flight makes the
   * machine refuse the refresh, or when it is refused once the view retires.
   */
  const startOver = (trigger: McpAppsTelemetry.Issues.RefreshTrigger) => {
    if (
      !send({ type: 'list', event: { type: 'refresh', filter: scope?.type } })
    ) {
      return undefined;
    }
    onRestart?.();
    // The list reloaded: the one shown, or, where the opening call gave no
    // list, the scope's type (as `categoryListsTransition` does).
    const reloaded =
      listing.status === 'unavailable' && scope ? scope.type : active;
    // Its first page: the refresh's fetch, or the one already in flight.
    const loading = firstPages.current.get(reloaded);
    // The view instance and display mode as of the refresh, not newer ones
    // by the time it settles.
    const trackRefresh = snapshotTrack();
    const displayMode = currentDisplayMode();
    void loading?.then((outcome) => {
      if (!outcome) return;
      // A page none of whose checks could be read fails the reload too.
      const loaded =
        outcome.type === 'pageLoaded' && !noChecksRead(outcome.page.checks);
      trackRefresh('mcp_app_view_refreshed', {
        trigger,
        outcome: loaded ? 'success' : 'error',
        display_mode: displayMode,
      });
    });
    return loading;
  };

  const reload: Reload = async () => {
    const before = listingCount(listing);
    // The refresh's fetch, or the first-page fetch already in flight.
    const loading = startOver('agent') ?? firstPages.current.get(active);
    if (!loading) throw new Error('The issues view did not reload.');
    const outcome = await loading;
    if (!outcome) throw new Error(CANNOT_RELOAD_MESSAGE);
    if (outcome.type === 'pageFailed') throw new Error(outcome.message);
    const { page } = outcome;
    return {
      before,
      after:
        page.total ??
        (page.next_cursor === null ? page.issues.length : undefined),
      checks: page.checks,
    };
  };

  // While the view opens, Refresh shows but is disabled until the scope is in.
  const opening = !delivered && openFailure === undefined;
  const server: ServerAccess =
    callTool && (scope || opening)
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
          countsLoading: !state.list.counts && list.loadingAll,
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
    send({ type: 'list', event }) && (await latestFetch.current) !== undefined;

  const detailEvent = (event: DetailEvent) => send({ type: 'detail', event });
  const shownLoad = openLoad(state.detail);
  // Only in fill, and only where each issue can be read.
  const detail: Detailing | undefined =
    layout === 'fill' && callTool && scope
      ? {
          shown:
            state.detail.open && shownLoad
              ? { issue: state.detail.open, load: shownLoad }
              : undefined,
          show: (issue) => detailEvent({ type: 'open', issue }),
          close: () => detailEvent({ type: 'close' }),
          retry: () => detailEvent({ type: 'retry' }),
          review: sendMessage
            ? (issue) => send({ type: 'reviewIssue', issue })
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
        if (!send({ type: 'toggled', issue })) return;
        const selection = currentSelection.current;
        track('mcp_app_issue_selected', {
          lint_name: issue.id,
          category: issue.category,
          severity: issue.severity,
          affected_count: issue.affected_count,
          selected_count: selection.size,
          selected: selection.has(issueKey(issue)),
          display_mode: currentDisplayMode(),
        });
      },
      clear: () => send({ type: 'cleared' }),
      review,
    },
    server,
  };
}
