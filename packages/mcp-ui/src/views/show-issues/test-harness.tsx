import type { IssueSummary } from '@supabase/mcp-server-supabase/show-issues';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { Profiler } from 'react';
import { vi } from 'vitest';
import { FakeBroadcastChannel } from '../../../test/fake-broadcast-channel';
import { AnnouncerProvider } from '../../shared/Announcer';
import { REFRESH_TOOL_NAME } from './refresh-tool';
import { ShowIssues } from './ShowIssues';
import { host } from './test-host';

// The mock of `useMcpView` lives in `test-host.ts`. Each test file registers
// it itself, because `vi.mock` is hoisted per test file and does not carry
// over from here:
//
//   vi.mock('../../shared/use-mcp-view', async () =>
//     (await import('./test-host')).mockUseMcpView()
//   );

export const PROJECT = 'abcdefghijklmnopqrst';

export const issue = (n: number, overrides: Partial<IssueSummary> = {}) =>
  ({
    id: `check_${String(n).padStart(2, '0')}`,
    category: 'security',
    title: `Issue ${n}`,
    severity: 'critical',
    affected_count: 3,
    ...overrides,
  }) satisfies IssueSummary;

export const issues = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => issue(from + index));

export function page({
  rows,
  total,
  next_cursor = null,
  checks = [],
  counts,
}: {
  rows: unknown[];
  total?: number;
  next_cursor?: string | null;
  checks?: unknown[];
  /** Each category's count, which a first page carries. */
  counts?: Record<string, number | null>;
}) {
  return {
    issues: rows,
    ...(total !== undefined && { total }),
    ...(counts !== undefined && { counts }),
    checks,
    next_cursor,
  };
}

export type Paging = { type: string; project_id: string | null };

/** `show_issues` delivered this page, to be paged with `paging`. */
export function delivered(
  first: ReturnType<typeof page>,
  paging: Paging = { type: 'all', project_id: PROJECT }
) {
  host.toolCall = {
    status: 'ready',
    data: {
      page: first,
      paging,
      opened: { at: 1, project: PROJECT },
      context: { project: { id: PROJECT } },
    },
  };
}

/** 23 issues: 20 delivered, 3 on the next server page. */
export function manyIssues(paging?: Paging) {
  delivered(
    page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' }),
    paging
  );
}

export const callTool =
  vi.fn<
    (
      name: string,
      args: Record<string, unknown>,
      meta?: Record<string, unknown>
    ) => Promise<unknown>
  >();
export const sendMessage = vi.fn<(text: string) => Promise<void>>();
export const updateModelContext = vi.fn<(params: unknown) => Promise<void>>();

/** The view's `refresh_issues_view`, as of the latest render. */
export const refreshTool = () =>
  host.tools?.().find((tool) => tool.name === REFRESH_TOOL_NAME);

/**
 * The model calls `refresh_issues_view`; resolves with what it sees, as
 * `registerViewTool` reports it.
 */
export async function callViewTool() {
  const tool = refreshTool();
  if (!tool) throw new Error('No refresh_issues_view');
  let result: unknown;
  await act(async () => {
    result = await tool.handler().then(
      (text) => ({ content: [{ type: 'text', text }] }),
      (err: Error) => ({
        content: [{ type: 'text', text: err.message }],
        isError: true,
      })
    );
  });
  return result;
}

/** Lets pending tool calls settle and re-render. */
export const settle = () =>
  act(() => new Promise((resolve) => setTimeout(resolve)));

/** `onCommit` runs after each render reaches the page. */
export function renderView({
  onCommit = () => {},
}: { onCommit?: () => void } = {}) {
  const view = () => (
    <Profiler id="show-issues" onRender={onCommit}>
      <AnnouncerProvider>
        <ShowIssues />
      </AnnouncerProvider>
    </Profiler>
  );
  const { container, rerender } = render(view());
  return {
    /** Renders again, as when the host sends the view something new. */
    rerender: () => rerender(view()),
    /**
     * The host changes the view's context: the listeners hear it in the same
     * tick as the view's state takes it, as in `useMcpView`.
     */
    hostContextChanged: (next: Record<string, unknown>) =>
      act(() => {
        host.hostContext = next;
        for (const listener of host.hostContextListeners) listener(next);
        rerender(view());
      }),
    titles: () =>
      [...container.querySelectorAll('.issue-row [data-slot="title"]')].map(
        (title) => title.textContent
      ),
    range: () =>
      container.querySelector('.pager [data-slot="range"]')?.textContent,
    section: () => container.querySelector('section')!,
    checkbox: (title: string) =>
      screen.getByRole<HTMLInputElement>('checkbox', { name: title }),
  };
}

/** Queries inside the view, not the announcer's live regions. */
export const inView = () => within(document.querySelector('section')!);

export const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole('button', { name }));

/** Fullscreen, once the host has measured the container's height. */
export const FILL = {
  displayMode: 'fullscreen',
  availableDisplayModes: ['inline', 'fullscreen'],
  containerDimensions: { width: 960, height: 700 },
};
/** `FILL` in a narrower container, as the load more and filter tests use. */
export const FILL_NARROW = {
  ...FILL,
  containerDimensions: { width: 600, height: 700 },
};
/** Inline: the view sets its own height, up to a cap. */
export const FIT = {
  displayMode: 'inline',
  availableDisplayModes: ['inline', 'fullscreen'],
  containerDimensions: { width: 600, maxHeight: 800 },
};

export const loadMore = () =>
  screen.queryByRole<HTMLButtonElement>('button', { name: 'Load more' });
export const retry = () =>
  screen.queryByRole<HTMLButtonElement>('button', { name: 'Retry' });

/** The "Details for ..." button of the row titled `title`. */
export const details = (title: string) =>
  screen.getByRole<HTMLButtonElement>('button', {
    name: `Details for ${title}`,
  });
export const detail = () =>
  document.querySelector<HTMLElement>('.issue-detail');

/** A promise the test settles itself, for an answer that comes late. */
export function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** The next `app_get_issue` call waits for `answer`. */
export function deferIssue() {
  let answer!: (value: unknown) => void;
  let fail!: (err: unknown) => void;
  callTool.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        answer = resolve;
        fail = reject;
      })
  );
  return {
    answer: (value: unknown) => act(async () => answer(value)),
    fail: (err: unknown) => act(async () => fail(err)),
  };
}

/** For `beforeEach`: a host that is loading, with nothing recorded. */
export function resetHost() {
  host.toolCall = { status: 'loading' };
  host.input = { project_id: PROJECT };
  callTool.mockReset();
  sendMessage.mockReset().mockResolvedValue(undefined);
  updateModelContext.mockReset().mockResolvedValue(undefined);
  host.callTool = callTool;
  host.sendMessage = sendMessage;
  host.openLink = undefined;
  host.updateModelContext = updateModelContext;
  host.tools = undefined;
  host.disabled = [];
  host.log = [];
  host.tracked = [];
  host.viewInstanceId = 'inst-1';
  host.app = null;
  host.hostContext = undefined;
  host.hostContextListeners.clear();
  host.displayModes = ['inline'];
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
}

/** For `afterEach`. */
export function cleanupView() {
  cleanup();
  vi.unstubAllGlobals();
  FakeBroadcastChannel.reset();
}
