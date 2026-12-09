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
 *   view: each event that may make a request gives the list the next id,
 *   used up once the event is accepted, request or not. A refresh drops
 *   every list but the one shown, so an answer for a dropped list finds none,
 *   and a list made again after the refresh only takes answers to its own,
 *   newer, requests.
 * - The counts come with the opening result and with a refresh's first
 *   page, which reads every category. A category's first load asks for none
 *   and keeps the counts the view has, so switching filter reads only that
 *   category. A refresh clears them until its page brings new ones.
 * - Fit layout has no filter, so it shows the opened filter's list:
 *   `showOpened` goes back to it, which is not the user changing filter,
 *   so it is a function the view calls and not an event.
 */
import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import type { IssueCounts } from '@supabase/mcp-server-supabase/show-issues';
import { z } from 'zod';
import type { Transition } from '../../shared/use-machine';
import {
  type Effect as ListEffect,
  type Event as ListEvent,
  initialIssuesList,
  issuesListTransition,
  type Listing,
  loadingList,
  type State as ListState,
} from './issues-list';
import { filterSchema, type IssueType } from './issues-schema';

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
  /**
   * Each category's count, from the opening result or the newest refresh:
   * a category's first load brings none.
   */
  counts?: IssueCounts;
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
  | { type: 'trackFilterChange'; filter: IssueType; cached: boolean };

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

/** Runs `event` in the list of `filter`; refused when there is none. */
function inList(state: State, filter: IssueType, event: ListEvent) {
  const list = state.lists[filter];
  if (!list) return null;
  const next = issuesListTransition(list, event);
  if (!next) return null;
  return {
    state: { ...state, lists: { ...state.lists, [filter]: next.state } },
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
          effects: [{ type: 'trackFilterChange', filter, cached: true }],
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
          { type: 'trackFilterChange', filter, cached: false },
          ...forList(next.effects, filter),
        ],
      };
    }

    case 'more':
    case 'retry': {
      const id = nextId(state);
      const next = inList(state, state.active, { type: event.type, id });
      if (!next) return null;
      return { ...next, state: { ...next.state, lastIssuedId: id } };
    }

    case 'refresh': {
      const list = activeList(state);
      // The list shown is the opening one, whose type was a guess: the
      // page query scope's type replaces it.
      const reopened = list.listing.status === 'unavailable' && event.filter;
      const filter = reopened || state.active;
      const id = nextId(state);
      const next = issuesListTransition(list, { type: 'refresh', id });
      // The list shown already reloads its first page, which brings counts:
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
          lastIssuedId: id,
        },
        effects: forList(next?.effects, filter),
      };
    }

    case 'pageLoaded':
    case 'pageFailed': {
      const next = inList(state, event.filter, event);
      if (!next) return null;
      // Only the opening page and a refresh's have counts, and only an
      // accepted answer is current. Any other keeps the counts there are.
      const counts =
        event.type === 'pageLoaded' && event.page.counts
          ? event.page.counts
          : next.state.counts;
      return { ...next, state: { ...next.state, counts } };
    }
  }
};

/** How many issues there are, if known: the total, or all are loaded. */
export const knownCount = (
  total: number | undefined,
  loaded: number,
  ended: boolean
) => total ?? (ended ? loaded : undefined);

/** The issues in a ready listing, if known: the total, or all are loaded. */
export function listingCount(listing: Listing) {
  if (listing.status !== 'ready') return undefined;
  return knownCount(
    listing.total,
    listing.items.length,
    listing.tail.status === 'end'
  );
}

/** The part of a tool's input schema that lists the types it takes. */
const toolInputSchema = z.object({
  properties: z.object({ type: z.object({ enum: z.array(z.unknown()) }) }),
});

/**
 * The types the tool that opened the view takes, from its input schema, if
 * the host sent the tool's definition (`toolInfo`). A server without the
 * health check leaves `health` out.
 */
function toolInputTypes(hostContext: McpUiHostContext | undefined) {
  const parsed = toolInputSchema.safeParse(
    hostContext?.toolInfo?.tool.inputSchema
  );
  return parsed.success ? parsed.data.properties.type.enum : undefined;
}

/**
 * Whether the server offers the health check, from the surest sign there is
 * so far: the counts, which leave out a category the platform doesn't offer;
 * else a loaded list's health check, `unsupported` there; else the opening
 * tool's input schema. With none of them, it is offered.
 */
export function healthOffered(
  lists: State,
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
  lists: State,
  active: IssueType,
  hostContext: McpUiHostContext | undefined
): IssueType[] {
  return filterSchema.options.filter(
    (option) =>
      option !== 'health' ||
      active === 'health' ||
      healthOffered(lists, hostContext)
  );
}
