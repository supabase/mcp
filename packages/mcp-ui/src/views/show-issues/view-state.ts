/**
 * The issues view's top-level state. Active, it holds the list, the
 * selection, the handoff, the issue detail, and how the list is framed: the
 * layout, and the view page shown in fit layout. Retired, once a newer issues view of the same
 * project has opened (`shared/use-supersession.ts`), it holds none of them:
 * a retired view cannot fetch, send a prompt or share a selection, because
 * every event but the one that retires it is refused. No flag has to be
 * checked before each call. Pure: the wiring runs the effects, and reports a
 * handoff's result with `sent` or `sendFailed`.
 */
import type { Layout } from '../../shared/use-display-mode';
import type { Transition } from '../../shared/use-machine';
import { type Handoff, type HandoffOrigin, initialHandoff } from './handoff';
import {
  type Effect as DetailEffect,
  type Event as DetailEvent,
  initialIssueDetail,
  issueDetailTransition,
  type State as DetailState,
} from './issue-detail';
import {
  activeList,
  categoryListsTransition,
  showOpened,
  initialCategoryLists,
  type Effect as ListsEffect,
  type Event as ListsEvent,
  type State as ListsState,
} from './category-lists';
import { PAGE_SIZE, pageWindow } from './issues-list';
import { type IssueSummary, type IssueType, issueKey } from './issues-schema';
import {
  emptySelection,
  type Selection,
  selectionOfType,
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
      /** The list for each category filter opened, and the one shown. */
      list: ListsState;
      selection: Selection;
      handoff: Handoff;
      /** The issue open in the detail, and each issue's full read. */
      detail: DetailState;
      frame: Frame;
      /**
       * The view page shown in fit layout, 0-based. Kept in fill, so fit
       * comes back to it unless the filter changed.
       */
      page: number;
    }
  | { status: 'retired' };

export type ActiveState = Extract<ViewState, { status: 'active' }>;

export type ViewEvent =
  | { type: 'list'; event: ListsEvent }
  /**
   * The host context framed the list anew. Back in fit from fill, which has
   * neither the detail nor the filter, the detail closes and the opened
   * filter's list shows again, dropping the selected issues it can't show,
   * which the user could neither see nor untick there. Neither comes back by
   * itself on the way back to fill.
   */
  | { type: 'reframed'; frame: Frame }
  /** Show view page `page` (fit layout's Previous and Next). */
  | { type: 'showPage'; page: number }
  | SelectionEvent
  /** The user pressed Review: hand the selected issues to the assistant. */
  | { type: 'review' }
  /**
   * The user pressed "Review this issue" in its detail: hand that one issue
   * to the assistant, whatever is selected.
   */
  | { type: 'reviewIssue'; issue: IssueSummary }
  | { type: 'detail'; event: DetailEvent }
  | { type: 'sent' }
  | { type: 'sendFailed'; message: string }
  /** A newer issues view of the same project has opened. */
  | { type: 'retire' };

export type ViewEffect =
  | ListsEffect
  | DetailEffect
  | { type: 'sendMessage'; issues: IssueSummary[]; origin: HandoffOrigin }
  /**
   * Share the whole selection with the model, and the filter shown where the
   * view has one (fill layout): each update replaces the last. Sent when
   * either changes.
   */
  | { type: 'shareSelection'; selection: Selection; filter?: IssueType }
  /** The view is no longer current: take back what it shared with the model. */
  | { type: 'clearModelContext' };

export const initialViewState: ActiveState = {
  status: 'active',
  list: initialCategoryLists,
  selection: emptySelection,
  handoff: initialHandoff,
  detail: initialIssueDetail,
  frame: { layout: 'fit', pageSize: PAGE_SIZE },
  page: 0,
};

type Step = { state: ActiveState; effects?: ViewEffect[] };

/**
 * Shares the selection in `state` with the model, and the filter shown in
 * fill layout.
 */
const share = (state: ActiveState): ViewEffect => ({
  type: 'shareSelection',
  selection: state.selection,
  filter: state.frame.layout === 'fill' ? state.list.active : undefined,
});

/** Starts sending `issues`, from `origin`, to the assistant. */
const sending = (
  state: ActiveState,
  issues: IssueSummary[],
  origin: HandoffOrigin
): { state: ActiveState; effects: ViewEffect[] } => ({
  state: { ...state, handoff: { status: 'sending', ...origin } },
  effects: [{ type: 'sendMessage', issues, origin }],
});

/** Enters `state`, whose selection changed, and shares it. */
const selected = (state: ActiveState) => ({ state, effects: [share(state)] });

/**
 * Enters fit layout from fill: closes the detail and shows the opened
 * filter's list, keeping only the selected issues it has. Shares the
 * selection if either changed.
 */
function backInFit(state: ActiveState): Step {
  const detail =
    issueDetailTransition(state.detail, { type: 'close' })?.state ??
    state.detail;
  const opened = showOpened(state.list);
  const selection = selectionOfType(state.selection, state.list.opened);
  const entered: ActiveState = {
    ...state,
    detail,
    list: opened?.state ?? state.list,
    selection,
  };
  const effects = opened?.effects ?? [];
  return {
    state: entered,
    effects:
      opened || selection !== state.selection
        ? [...effects, share(entered)]
        : effects,
  };
}

/**
 * Asks for the next server page when, in fit layout, the page shown reaches
 * past the loaded rows (`needsMore`). Never in fill, where only "Load more"
 * asks, and never after a failed tail, which waits for Refresh (or Retry, in
 * fill).
 */
function withRowsShown(step: Step): Step {
  const { state } = step;
  const { listing } = activeList(state.list);
  if (
    state.frame.layout !== 'fit' ||
    listing.status !== 'ready' ||
    !pageWindow(listing, state.page, state.frame.pageSize).needsMore
  ) {
    return step;
  }
  const more = categoryListsTransition(state.list, { type: 'more' });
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
  return next && withRowsShown(next);
};

const activeTransition: Transition<
  ActiveState,
  Exclude<ViewEvent, { type: 'retire' }>,
  ViewEffect
> = (state, event) => {
  switch (event.type) {
    case 'list': {
      const next = categoryListsTransition(state.list, event.event);
      if (!next) return null;
      // A refresh closes the detail and drops each issue's read: what the
      // list reloads may not have the issue any more. A filter change keeps
      // it open, as it keeps the selection.
      const reset =
        event.event.type === 'refresh'
          ? issueDetailTransition(state.detail, { type: 'reset' })
          : null;
      // A new filter, or a reload, starts at the first view page.
      const restarted =
        event.event.type === 'select' || event.event.type === 'refresh';
      const entered: ActiveState = {
        ...state,
        list: next.state,
        detail: reset?.state ?? state.detail,
        page: restarted ? 0 : state.page,
      };
      const effects: ViewEffect[] = next.effects ?? [];
      // The model hears which filter the user is looking at, with the
      // selection. Not when the opening result sets the first one.
      const filtered =
        event.event.type === 'select' &&
        next.state.active !== state.list.active;
      return {
        state: entered,
        effects: filtered ? [...effects, share(entered)] : effects,
      };
    }
    case 'reframed': {
      const { frame } = event;
      if (
        frame.layout === state.frame.layout &&
        frame.pageSize === state.frame.pageSize
      ) {
        return null;
      }
      const reframed: ActiveState = { ...state, frame };
      return state.frame.layout === 'fill' && frame.layout === 'fit'
        ? backInFit(reframed)
        : { state: reframed };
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
      return selected({ ...state, selection });
    }
    case 'review':
      // One send at a time, and only with something to send.
      if (state.handoff.status === 'sending' || !state.selection.size) {
        return null;
      }
      return sending(state, [...state.selection.values()], {
        from: 'selection_bar',
      });
    case 'reviewIssue':
      if (state.handoff.status === 'sending') return null;
      return sending(state, [event.issue], {
        from: 'detail',
        issue: issueKey(event.issue),
      });
    case 'sent': {
      const { handoff } = state;
      if (handoff.status !== 'sending') return null;
      const handed: ActiveState = {
        ...state,
        handoff: { ...handoff, status: 'handed' },
      };
      // On success only: on failure the selection stays for another try.
      // One issue reviewed from its detail leaves the selection alone.
      return handoff.from === 'selection_bar' && state.selection.size
        ? selected({ ...handed, selection: emptySelection })
        : { state: handed };
    }
    case 'sendFailed': {
      const { handoff } = state;
      if (handoff.status !== 'sending') return null;
      return {
        state: {
          ...state,
          handoff: { ...handoff, status: 'failed', message: event.message },
        },
      };
    }
    case 'detail': {
      const next = issueDetailTransition(state.detail, event.event);
      if (!next) return null;
      return {
        state: { ...state, detail: next.state },
        effects: next.effects,
      };
    }
  }
};
