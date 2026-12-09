import type { IssueSummary } from '@supabase/mcp-server-supabase/show-issues';
import { describe, expect, it } from 'vitest';
import { ToolCallError } from '../../shared/call-tool';
import {
  AFFECTED_SHOWN,
  affectedWindow,
  DETAIL_FAILED_MESSAGE,
  detailFailure,
  type Event,
  ISSUE_GONE_MESSAGE,
  initialIssueDetail,
  issueDetailTransition,
  openLoad,
  type State,
} from './issue-detail';
import { ISSUE_NOT_FOUND_CODE } from './issues-client';
import {
  type AffectedObject,
  issueKey,
  type ParsedIssue,
} from './issues-schema';

const issue = (id: string): IssueSummary => ({
  id,
  category: 'security',
  title: `Title ${id}`,
  severity: 'critical',
  affected_count: 1,
});
const a = issue('a');
const b = issue('b');

const full = (summary: IssueSummary): ParsedIssue => ({
  id: summary.id,
  category: summary.category,
  description: 'Description',
  affected: [],
});

/** Runs events in order; a refused one throws. Returns the last effects. */
function run(state: State, ...events: Event[]) {
  let effects: unknown[] = [];
  for (const event of events) {
    const next = issueDetailTransition(state, event);
    if (!next) throw new Error(`${event.type} not allowed`);
    state = next.state;
    effects = next.effects ?? [];
  }
  return { state, effects };
}

const loaded = (summary: IssueSummary, request: number): Event => ({
  type: 'loaded',
  key: issueKey(summary),
  request,
  issue: full(summary),
});
const failed = (
  summary: IssueSummary,
  request: number,
  retry = true
): Event => ({
  type: 'failed',
  key: issueKey(summary),
  request,
  message: 'Down',
  retry,
});

describe('issue detail', () => {
  it('opens an issue and reads it', () => {
    const { state, effects } = run(initialIssueDetail, {
      type: 'open',
      issue: a,
    });
    expect(state.open).toBe(a);
    expect(openLoad(state)).toEqual({ status: 'loading', request: 1 });
    expect(effects).toEqual([
      { type: 'trackDetailOpen', issue: a },
      { type: 'fetchIssue', issue: a, request: 1 },
    ]);
  });

  it('reads an issue once: opening it again shows the read', () => {
    const { state, effects } = run(
      initialIssueDetail,
      { type: 'open', issue: a },
      loaded(a, 1),
      { type: 'close' },
      { type: 'open', issue: a }
    );
    expect(openLoad(state)).toEqual({ status: 'loaded', issue: full(a) });
    expect(effects).toEqual([{ type: 'trackDetailOpen', issue: a }]);
  });

  it('does nothing when the open issue is opened again', () => {
    const { state } = run(initialIssueDetail, { type: 'open', issue: a });
    expect(issueDetailTransition(state, { type: 'open', issue: a })).toBeNull();
  });

  it('keeps an answer for an issue no longer open, without showing it', () => {
    const { state } = run(
      initialIssueDetail,
      { type: 'open', issue: a },
      { type: 'open', issue: b },
      loaded(a, 1)
    );
    expect(state.open).toBe(b);
    expect(openLoad(state)).toEqual({ status: 'loading', request: 2 });
    // Back to A: its answer, with no second request.
    const back = run(state, { type: 'open', issue: a });
    expect(openLoad(back.state)).toEqual({ status: 'loaded', issue: full(a) });
    expect(back.effects).toEqual([{ type: 'trackDetailOpen', issue: a }]);
  });

  it('takes only the answer to the newest request for an issue', () => {
    const { state } = run(
      initialIssueDetail,
      { type: 'open', issue: a },
      failed(a, 1),
      { type: 'retry' }
    );
    // The first request's answer, late: not this read's.
    expect(issueDetailTransition(state, loaded(a, 1))).toBeNull();
    expect(openLoad(run(state, loaded(a, 2)).state)?.status).toBe('loaded');
  });

  it('reads a failed issue again when it opens again, or on Retry', () => {
    const failedOnce = run(
      initialIssueDetail,
      { type: 'open', issue: a },
      failed(a, 1)
    ).state;
    expect(openLoad(failedOnce)).toEqual({
      status: 'failed',
      message: 'Down',
      retry: true,
    });

    expect(run(failedOnce, { type: 'retry' }).effects).toEqual([
      { type: 'fetchIssue', issue: a, request: 2 },
    ]);
    expect(
      run(failedOnce, { type: 'close' }, { type: 'open', issue: a }).effects
    ).toEqual([
      { type: 'trackDetailOpen', issue: a },
      { type: 'fetchIssue', issue: a, request: 2 },
    ]);
  });

  it('offers no Retry where asking again cannot help, or while loading', () => {
    const loading = run(initialIssueDetail, { type: 'open', issue: a }).state;
    expect(issueDetailTransition(loading, { type: 'retry' })).toBeNull();
    const gone = run(loading, failed(a, 1, false)).state;
    expect(issueDetailTransition(gone, { type: 'retry' })).toBeNull();
  });

  it('closes and drops every read on reset, refusing answers made before it', () => {
    const { state } = run(
      initialIssueDetail,
      { type: 'open', issue: b },
      loaded(b, 1),
      { type: 'open', issue: a },
      { type: 'reset' }
    );
    expect(state.open).toBeUndefined();
    expect(state.loads.size).toBe(0);
    expect(issueDetailTransition(state, loaded(a, 2))).toBeNull();

    // Read again after it, with a new request id.
    const again = run(state, { type: 'open', issue: a });
    expect(again.effects).toContainEqual({
      type: 'fetchIssue',
      issue: a,
      request: 3,
    });
    expect(issueDetailTransition(again.state, loaded(a, 2))).toBeNull();
  });

  it('refuses closing or resetting with nothing to close or drop', () => {
    expect(
      issueDetailTransition(initialIssueDetail, { type: 'close' })
    ).toBeNull();
    expect(
      issueDetailTransition(initialIssueDetail, { type: 'reset' })
    ).toBeNull();
  });
});

describe('detailFailure', () => {
  it('says the issue may be fixed, with no Retry, when the server no longer reports it', () => {
    expect(
      detailFailure(new ToolCallError('Not found', ISSUE_NOT_FOUND_CODE))
    ).toEqual({ message: ISSUE_GONE_MESSAGE, retry: false });
  });

  it('offers Retry for any other failure, without its message', () => {
    for (const err of [
      new ToolCallError('Forbidden', 'other_code'),
      new Error('Network down'),
      'boom',
    ]) {
      expect(detailFailure(err)).toEqual({
        message: DETAIL_FAILED_MESSAGE,
        retry: true,
      });
    }
  });
});

describe('affectedWindow', () => {
  const objects = (count: number): AffectedObject[] =>
    Array.from({ length: count }, (_, index) => ({
      id: `object-${index}`,
      resource: { type: 'table', name: `table_${index}`, schema: 'public' },
      detail: '',
      severity: 'warning',
    }));

  it('shows a few objects whole', () => {
    const few = objects(3);
    expect(affectedWindow(few, 3, false)).toEqual({
      shown: few,
      hidden: 0,
      unsent: 0,
    });
  });

  it('folds objects past the first few until unfolded', () => {
    const many = objects(AFFECTED_SHOWN + 4);
    expect(affectedWindow(many, undefined, false)).toEqual({
      shown: many.slice(0, AFFECTED_SHOWN),
      hidden: 4,
      unsent: 0,
    });
    expect(affectedWindow(many, undefined, true)).toEqual({
      shown: many,
      hidden: 0,
      unsent: 0,
    });
  });

  it('counts the objects the server left out', () => {
    const many = objects(AFFECTED_SHOWN + 4);
    expect(affectedWindow(many, 50, false).unsent).toBe(36);
    expect(affectedWindow(many, 50, true).unsent).toBe(36);
  });
});
