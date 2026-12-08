/**
 * The issues view's lists, one per category filter, and which one is shown.
 * Each is the list machine of `issues-list.ts`, unchanged: this layer only
 * keeps them and routes each event to one. Pure: the wiring runs the
 * `fetchPage` effects and sends each answer back with the `filter` its
 * request was made for.
 *
 * - A category's list stays until a refresh, so going back to it shows it at
 *   once and sends no request. Each keeps its own cursor (a cursor encodes
 *   its type, and the server rejects one sent for another), and Load more
 *   appends to the list shown only.
 * - An answer lands in the list of the type it was asked for, shown or not.
 *   Each list takes only the answer to the request it awaits, so a list
 *   already loading sends no second request.
 * - Request ids are handed out here, not by the lists, and never repeat in a
 *   view: each event that may make a request gives the list the next id, and
 *   that id is used up only if the list made the request. A refresh drops
 *   every list but the one shown, so an answer for a dropped list finds none,
 *   and a list made again after the refresh only takes answers to its own,
 *   newer, requests.
 * - The counts come with each first page (the opening result, a refresh, a
 *   category's first load); a refresh clears them until its page brings new
 *   ones.
 * - Fit layout has no filter, so it shows the opened filter's list:
 *   `showOpened` goes back to it, which is not the user changing filter,
 *   so it is a function the view calls and not an event.
 */
import type { Transition } from '../../shared/use-machine';
import {
  type Effect as ListEffect,
  type Event as ListEvent,
  initialIssuesList,
  issuesListTransition,
  loadingList,
  type State as ListState,
} from './issues-list';
import type { IssueCounts, IssueType } from './issues-schema';

/** The opening tool call's result, or why there was none. */
type Opening = Extract<ListEvent, { type: 'delivered' | 'openFailed' }>;
/** The answer to a page request. */
type Answer = Extract<ListEvent, { type: 'pageLoaded' | 'pageFailed' }>;

export type State = {
  /** The category filter shown. */
  active: IssueType;
  /** The type the view opened with, whose list fit layout shows. */
  opened: IssueType;
  /**
   * One list per type opened since the last refresh, each with the id of
   * the request it awaits, if any. There is always one for `active`.
   */
  lists: Partial<Record<IssueType, ListState>>;
  /** The last request id handed out, to any list; the next is one more. */
  lastIssuedId: number;
  /** Each category's count, from the newest first page that had them. */
  counts?: IssueCounts;
  /**
   * The type of the list the last refresh reloaded. While that list loads
   * its first page, the view is refreshing; another list loading its first
   * page is only a category opened for the first time.
   */
  reloaded?: IssueType;
};

export type Event =
  /** The opening result, for the type its first page was cut for. */
  | (Opening & { filter: IssueType })
  /** Show the list for `filter`, and load its first page if it has none. */
  | { type: 'select'; filter: IssueType }
  /** For the list shown, which gets the next request id. */
  | { type: 'more' }
  | { type: 'retry' }
  /**
   * Reload the list shown and drop the others and the counts. `filter` is
   * the type to reload when the opening call gave no list, whose type was
   * then only a guess from the tool input.
   */
  | { type: 'refresh'; filter?: IssueType }
  /** The answer to a request made for the list of `filter`. */
  | (Answer & { filter: IssueType });

export type Effect =
  /** Fetch a page for the list of `filter`. */
  | (ListEffect & { filter: IssueType })
  /**
   * The filter shown changed, to a list that was `cached` (no request) or
   * not. Where `mcp_app_filter_changed` would be tracked.
   */
  | { type: 'filterChanged'; filter: IssueType; cached: boolean };

export const initialCategoryLists: State = {
  active: 'all',
  opened: 'all',
  lists: { all: initialIssuesList },
  lastIssuedId: 0,
};

/** The list shown. */
export const activeList = (state: State): ListState =>
  state.lists[state.active] ?? initialIssuesList;

const forList = (effects: ListEffect[] = [], filter: IssueType): Effect[] =>
  effects.map((effect) => ({ ...effect, filter }));

/** The id the next request gets. */
const nextId = (state: State) => state.lastIssuedId + 1;

/**
 * The last id handed out once a list's `effects` run: a list makes at most
 * one request per event, with the id the event gave it.
 */
const issuedAfter = (state: State, effects: ListEffect[] = []) =>
  effects[0]?.request.id ?? state.lastIssuedId;

/** Runs `event` in the list of `filter`; refused when there is none. */
function inList(state: State, filter: IssueType, event: ListEvent) {
  const list = state.lists[filter];
  if (!list) return null;
  const next = issuesListTransition(list, event);
  if (!next) return null;
  return {
    state: {
      ...state,
      lists: { ...state.lists, [filter]: next.state },
      lastIssuedId: issuedAfter(state, next.effects),
    },
    effects: forList(next.effects, filter),
  };
}

/**
 * Shows the opened filter's list again, loading its first page if a refresh
 * dropped it. Null while that list is the one shown. Not an event: only the
 * view does it, on the way back to fit layout.
 */
export function showOpened(
  state: State
): ReturnType<Transition<State, Event, Effect>> {
  const { opened } = state;
  if (opened === state.active) return null;
  if (state.lists[opened]) return { state: { ...state, active: opened } };
  const id = nextId(state);
  const next = loadingList(id);
  return {
    state: {
      ...state,
      active: opened,
      lists: { ...state.lists, [opened]: next.state },
      lastIssuedId: id,
    },
    effects: forList(next.effects, opened),
  };
}

export const categoryListsTransition: Transition<State, Event, Effect> = (
  state,
  event
) => {
  switch (event.type) {
    case 'delivered':
    case 'openFailed': {
      const next = inList(state, state.active, event);
      if (!next) return null;
      // The opening list belongs to the type the result was cut for.
      return {
        state: {
          ...next.state,
          active: event.filter,
          opened: event.filter,
          lists: { [event.filter]: activeList(next.state) },
          counts: event.type === 'delivered' ? event.page.counts : undefined,
        },
      };
    }

    case 'select': {
      const { filter } = event;
      if (filter === state.active) return null;
      // Nothing to filter until the opening result is in.
      if (activeList(state).listing.status === 'opening') return null;
      if (state.lists[filter]) {
        return {
          state: { ...state, active: filter },
          effects: [{ type: 'filterChanged', filter, cached: true }],
        };
      }
      const id = nextId(state);
      const next = loadingList(id);
      return {
        state: {
          ...state,
          active: filter,
          lists: { ...state.lists, [filter]: next.state },
          lastIssuedId: id,
        },
        effects: [
          { type: 'filterChanged', filter, cached: false },
          ...forList(next.effects, filter),
        ],
      };
    }

    case 'more':
    case 'retry':
      return inList(state, state.active, {
        type: event.type,
        id: nextId(state),
      });

    case 'refresh': {
      const list = activeList(state);
      // The list shown is the opening one, whose type was a guess: the
      // scope's type replaces it.
      const reopened = list.listing.status === 'unavailable' && event.filter;
      const filter = reopened || state.active;
      const next = issuesListTransition(list, {
        type: 'refresh',
        id: nextId(state),
      });
      // The list shown already loads its first page, which brings counts:
      // it isn't asked for twice, but the other lists and the counts still
      // go. With nothing else to drop, the refresh changes nothing.
      const dropsOthers =
        Object.keys(state.lists).length > 1 || state.counts !== undefined;
      if (!next && !dropsOthers) return null;
      return {
        state: {
          active: filter,
          opened: reopened || state.opened,
          lists: { [filter]: next?.state ?? list },
          lastIssuedId: issuedAfter(state, next?.effects),
          reloaded: filter,
        },
        effects: forList(next?.effects, filter),
      };
    }

    case 'pageLoaded':
    case 'pageFailed': {
      const next = inList(state, event.filter, event);
      if (!next) return null;
      // Only a first page has counts, and only an accepted one is current.
      const counts =
        event.type === 'pageLoaded' && event.page.counts
          ? event.page.counts
          : next.state.counts;
      return { ...next, state: { ...next.state, counts } };
    }
  }
};
