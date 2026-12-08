/**
 * The issue detail (fill layout): which issue is open, and each issue's full
 * read (`app_get_issue`), kept by issue key for the life of the view. Pure:
 * the wiring runs the `fetchIssue` effects and sends each answer back with
 * the key and request id it was made with.
 *
 * - Opening an issue whose read is in, or still on its way, sends no request.
 *   One whose read failed is asked for again.
 * - An answer lands only on the read it answers: the newest request for its
 *   key. It is kept whether or not that issue is still open, so opening B
 *   while A loads, then A again, shows A's answer when it comes.
 * - `reset` (a refresh) closes the detail and drops every read, so an answer
 *   to a request made before it finds nothing to land on. Request ids never
 *   repeat in a view, so a read made again after it takes only its own.
 * - Nothing here is shared with the model or tracked: the affected objects
 *   name things the user created.
 */
import type { Transition } from '../../shared/use-machine';
import {
  type IssueKey,
  type IssueSummary,
  issueKey,
  type ParsedIssue,
} from './issues-schema';

/** How one issue's full read is going. */
export type DetailLoad =
  | { status: 'loading'; request: number }
  | { status: 'loaded'; issue: ParsedIssue }
  /**
   * `retry` is false where asking again can't help (the issue is gone):
   * Refresh, which closes the detail, is the way on.
   */
  | { status: 'failed'; message: string; retry: boolean };

export type State = {
  /** The issue open, as its row has it. */
  open?: IssueSummary;
  /** Each issue's read since the last refresh. */
  loads: ReadonlyMap<IssueKey, DetailLoad>;
  /** The newest request id. */
  lastRequest: number;
};

/** The answer to a read, for the key and request it was made with. */
type Answer = { key: IssueKey; request: number } & (
  | { type: 'loaded'; issue: ParsedIssue }
  | { type: 'failed'; message: string; retry: boolean }
);

export type Event =
  /** Open `issue`'s detail, reading it if it has no read in or on its way. */
  | { type: 'open'; issue: IssueSummary }
  | { type: 'close' }
  /** Read the open issue again, after its read failed. */
  | { type: 'retry' }
  /** A refresh: close the detail and drop every read. */
  | { type: 'reset' }
  | Answer;

export type Effect =
  | { type: 'fetchIssue'; issue: IssueSummary; request: number }
  /**
   * The detail of `issue` opened, its read `cached` (in or on its way) or
   * not. Where `mcp_app_issue_detail_opened` will be tracked.
   */
  | { type: 'detailOpened'; issue: IssueSummary; cached: boolean };

export const initialIssueDetail: State = {
  loads: new Map(),
  lastRequest: 0,
};

/** The open issue's read: loading until its first request is made. */
export function openLoad(state: State): DetailLoad | undefined {
  if (!state.open) return undefined;
  return (
    state.loads.get(issueKey(state.open)) ?? { status: 'loading', request: 0 }
  );
}

/** `state` with `issue` read again: a new request, and the effect to make it. */
function read(state: State, issue: IssueSummary) {
  const request = state.lastRequest + 1;
  const loads = new Map(state.loads);
  loads.set(issueKey(issue), { status: 'loading', request });
  return {
    state: { ...state, loads, lastRequest: request },
    effect: { type: 'fetchIssue', issue, request } satisfies Effect,
  };
}

export const issueDetailTransition: Transition<State, Event, Effect> = (
  state,
  event
) => {
  switch (event.type) {
    case 'open': {
      const { issue } = event;
      const key = issueKey(issue);
      if (state.open && issueKey(state.open) === key) return null;
      const load = state.loads.get(key);
      const opened = { ...state, open: issue };
      if (load && load.status !== 'failed') {
        return {
          state: opened,
          effects: [{ type: 'detailOpened', issue, cached: true }],
        };
      }
      const next = read(opened, issue);
      return {
        state: next.state,
        effects: [{ type: 'detailOpened', issue, cached: false }, next.effect],
      };
    }

    case 'close':
      if (!state.open) return null;
      return { state: { ...state, open: undefined } };

    case 'retry': {
      const load = openLoad(state);
      if (!state.open || load?.status !== 'failed' || !load.retry) return null;
      const next = read(state, state.open);
      return { state: next.state, effects: [next.effect] };
    }

    case 'reset':
      if (!state.open && !state.loads.size) return null;
      return {
        state: { ...state, open: undefined, loads: new Map() },
      };

    case 'loaded':
    case 'failed': {
      const load = state.loads.get(event.key);
      if (load?.status !== 'loading' || load.request !== event.request) {
        return null;
      }
      const loads = new Map(state.loads);
      loads.set(
        event.key,
        event.type === 'loaded'
          ? { status: 'loaded', issue: event.issue }
          : { status: 'failed', message: event.message, retry: event.retry }
      );
      return { state: { ...state, loads } };
    }
  }
};
