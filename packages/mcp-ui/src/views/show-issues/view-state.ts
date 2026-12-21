/**
 * The issues view's top-level state. Active, it holds the list, the
 * selection, the handoff, and how the list is framed: the
 * layout, and the view page shown in fit layout. Retired, once a newer issues view of the same
 * project has opened (`shared/use-supersession.ts`), it holds none of them:
 * a retired view cannot fetch, send a prompt or share a selection, because
 * every event but the one that retires it is refused. No flag has to be
 * checked before each call. Pure: the wiring runs the effects, and reports a
 * handoff's result with `sent` or `sendFailed`.
 */
import type { Layout } from '../../shared/use-display-mode';
import type { Transition } from '../../shared/use-machine';
import { type Handoff, initialHandoff } from './handoff';
import {
  type Effect as ListEffect,
  type Event as ListEvent,
  initialIssuesList,
  issuesListTransition,
  PAGE_SIZE,
  pageWindow,
  type State as ListState,
} from './issues-list';
import { type IssueSummary, issueKey } from './issues-schema';
import {
  emptySelection,
  refreshSelection,
  type Selection,
  type SelectionEvent,
  selectionReducer,
} from './selection';

/**
 * How the host lays the list out (see `shared/use-display-mode.ts`): fit
 * shows one view page of `pageSize` rows at a time, fill every loaded row.
 */
export type Frame = { layout: Layout; pageSize: number };

export type ViewState =
  | {
      status: 'active';
      list: ListState;
      selection: Selection;
      handoff: Handoff;
      frame: Frame;
      /**
       * The view page shown in fit layout, 0-based. Kept in fill, so fit
       * comes back to it.
       */
      page: number;
    }
  | { status: 'retired' };

export type ActiveState = Extract<ViewState, { status: 'active' }>;

export type ViewEvent =
  | { type: 'list'; event: ListEvent }
  /** The host context framed the list anew. */
  | { type: 'reframed'; frame: Frame }
  /** Show view page `page` (fit layout's Previous and Next). */
  | { type: 'showPage'; page: number }
  | SelectionEvent
  /** The user pressed Review: hand the selected issues to the assistant. */
  | { type: 'review' }
  | { type: 'sent' }
  | { type: 'sendFailed'; message: string }
  /** A newer issues view of the same project has opened. */
  | { type: 'retire' };

export type ViewEffect =
  | ListEffect
  | { type: 'sendMessage'; issues: IssueSummary[] }
  /**
   * Share the whole selection with the model: each update replaces the last,
   * and an empty one clears it. Sent when it changes.
   */
  | { type: 'shareSelection'; selection: Selection }
  /**
   * The user ticked or unticked `issue`, which is now `selected`, leaving
   * `selectedCount` selected. Where `mcp_app_issue_selected` is tracked.
   */
  | {
      type: 'trackIssueToggle';
      issue: IssueSummary;
      selected: boolean;
      selectedCount: number;
    }
  /** The view is no longer current: take back what it shared with the model. */
  | { type: 'clearModelContext' };

export const initialViewState: ActiveState = {
  status: 'active',
  list: initialIssuesList,
  selection: emptySelection,
  handoff: initialHandoff,
  frame: { layout: 'fit', pageSize: PAGE_SIZE },
  page: 0,
};

type Step = { state: ActiveState; effects?: ViewEffect[] };

/** Shares the selection in `state` with the model. */
const share = (state: ActiveState): ViewEffect => ({
  type: 'shareSelection',
  selection: state.selection,
});

/** Shares the selection with the model whenever it changed. */
function withShared(before: ActiveState, step: Step): Step {
  const { state } = step;
  if (state.selection === before.selection) return step;
  return { ...step, effects: [...(step.effects ?? []), share(state)] };
}

/**
 * Asks for the next server page when, in fit layout, the page shown reaches
 * past the loaded rows (`needsMore`). Never in fill, where only "Load more"
 * asks, and never after a failed tail, which waits for Refresh (or Retry, in
 * fill).
 */
function withRowsShown(step: Step): Step {
  const { state } = step;
  const { listing } = state.list;
  if (
    state.frame.layout !== 'fit' ||
    listing.status !== 'ready' ||
    !pageWindow(listing, state.page, state.frame.pageSize).needsMore
  ) {
    return step;
  }
  const more = issuesListTransition(state.list, { type: 'more' });
  if (!more) return step;
  return {
    state: { ...state, list: more.state },
    effects: [...(step.effects ?? []), ...(more.effects ?? [])],
  };
}

export const viewTransition: Transition<ViewState, ViewEvent, ViewEffect> = (
  state,
  event
) => {
  if (state.status === 'retired') return null;
  if (event.type === 'retire') {
    return {
      state: { status: 'retired' },
      effects: [{ type: 'clearModelContext' }],
    };
  }
  const next = activeTransition(state, event);
  return next && withRowsShown(withShared(state, next));
};

const activeTransition: Transition<
  ActiveState,
  Exclude<ViewEvent, { type: 'retire' }>,
  ViewEffect
> = (state, event) => {
  switch (event.type) {
    case 'list': {
      const next = issuesListTransition(state.list, event.event);
      if (!next) return null;
      // A reload starts at the first view page.
      const restarted = event.event.type === 'refresh';
      const { listing } = next.state;
      const entered: ActiveState = {
        ...state,
        list: next.state,
        page: restarted ? 0 : state.page,
      };
      if (event.event.type === 'pageLoaded' && listing.status === 'ready') {
        const { handoff, selection } = state;
        if (handoff.status === 'sending') {
          // Keep the shared selection in sync with the message in flight.
          // Later pages can update other summaries before it settles.
          entered.handoff = {
            ...handoff,
            pendingSelection: refreshSelection(
              handoff.pendingSelection ?? selection,
              listing.items
            ),
          };
        } else {
          entered.selection = refreshSelection(selection, listing.items);
        }
      }
      return { state: entered, effects: next.effects };
    }
    case 'reframed': {
      const { frame } = event;
      if (
        frame.layout === state.frame.layout &&
        frame.pageSize === state.frame.pageSize
      ) {
        return null;
      }
      return { state: { ...state, frame } };
    }
    case 'showPage': {
      const page = Math.max(0, event.page);
      if (page === state.page) return null;
      return { state: { ...state, page } };
    }
    case 'toggled':
    case 'cleared': {
      // Frozen while a review is sent: the ack clears the selection, which
      // must then be exactly what was sent.
      if (state.handoff.status === 'sending') return null;
      const selection = selectionReducer(state.selection, event);
      if (selection === state.selection) return null;
      const entered: ActiveState = { ...state, selection };
      if (event.type === 'cleared') return { state: entered };
      const { issue } = event;
      return {
        state: entered,
        effects: [
          {
            type: 'trackIssueToggle',
            issue,
            selected: selection.has(issueKey(issue)),
            selectedCount: selection.size,
          },
        ],
      };
    }
    case 'review':
      // One send at a time, and only with something to send.
      if (state.handoff.status === 'sending' || !state.selection.size) {
        return null;
      }
      return {
        state: { ...state, handoff: { status: 'sending' } },
        effects: [
          { type: 'sendMessage', issues: [...state.selection.values()] },
        ],
      };
    case 'sent': {
      if (state.handoff.status !== 'sending') return null;
      const handed: ActiveState = { ...state, handoff: { status: 'handed' } };
      // On success only: on failure the selection stays for another try.
      return {
        state: state.selection.size
          ? { ...handed, selection: emptySelection }
          : handed,
      };
    }
    case 'sendFailed':
      if (state.handoff.status !== 'sending') return null;
      return {
        state: {
          ...state,
          selection: state.handoff.pendingSelection ?? state.selection,
          handoff: { status: 'failed', message: event.message },
        },
      };
  }
};
