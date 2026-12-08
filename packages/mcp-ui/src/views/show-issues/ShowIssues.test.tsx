import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnnouncerProvider } from '../../shared/Announcer';
import { ToolCallError } from '../../shared/call-tool';
import { FakeBroadcastChannel } from '../../../test/fake-broadcast-channel';
import {
  EmptyMessageError,
  MessageTooLongError,
} from '../../shared/send-message';
import { readViewData } from '../../shared/tool-result';
import type { McpViewTool, ToolCallState } from '../../shared/use-mcp-view';
import { viewsChannelName } from '../../shared/use-supersession';
import type { IssueSummary } from './issues-schema';
import { INVALID_CURSOR_CODE, LIST_CHANGED_MESSAGE } from './issues-list';
import { reviewIssuesPrompt } from './prompts';
import { OUT_OF_STEP_MESSAGE } from './issues-schema';
import { type Selection, selectionContext } from './selection';
import {
  CANNOT_RELOAD_MESSAGE,
  REFRESH_TOOL_DESCRIPTION,
  REFRESH_TOOL_NAME,
} from './refresh-tool';
import { RETIRED_NOTICE, ShowIssues } from './ShowIssues';
import { ISSUE_GONE_MESSAGE, SEND_FAILED_MESSAGE } from './use-issues';

const { host } = vi.hoisted(() => ({
  host: {
    toolCall: { status: 'loading' } as ToolCallState<unknown>,
    input: undefined as Record<string, unknown> | undefined,
    callTool: undefined as
      | ((
          name: string,
          args: Record<string, unknown>,
          meta?: Record<string, unknown>
        ) => Promise<unknown>)
      | undefined,
    sendMessage: undefined as ((text: string) => Promise<void>) | undefined,
    openLink: undefined as ((url: string) => void) | undefined,
    updateModelContext: undefined as
      | ((params: unknown) => Promise<void>)
      | undefined,
    /** The reader the view gave `useMcpView`. */
    read: undefined as unknown,
    /** The view's tools, as of the latest render. */
    tools: undefined as (() => readonly McpViewTool[]) | undefined,
    /** The tools a render disabled, once each. */
    disabled: [] as string[],
    /** What happened to the app, in order. */
    log: [] as string[],
    /** The product events the view tracked, in order. */
    tracked: [] as {
      event: string;
      properties: unknown;
      viewInstanceId?: string;
    }[],
    /** The current view instance, which a newer tool result replaces. */
    viewInstanceId: 'inst-1' as string | undefined,
    /** The connected app, as far as the view uses it directly. */
    app: null as {
      requestDisplayMode: (params: {
        mode: string;
      }) => Promise<{ mode: string }>;
    } | null,
    hostContext: undefined as Record<string, unknown> | undefined,
    /** Who hears each host context change (`onHostContextChange`). */
    hostContextListeners: new Set<(hostContext: unknown) => void>(),
    onHostContextChange: (listener: (hostContext: unknown) => void) => {
      host.hostContextListeners.add(listener);
      return () => {
        host.hostContextListeners.delete(listener);
      };
    },
    /** The display modes the view declared, from its HTML's marker. */
    displayModes: ['inline'] as string[],
  },
}));

// As the real hook: the view's tools are registered, then the app connects.
// Calls go to the latest render's tools, and a disabled tool stays disabled.
vi.mock('../../shared/use-mcp-view', async () => {
  const { useEffect } = await import('react');
  return {
    useMcpView: (
      _name: string,
      options: {
        tools?: () => readonly McpViewTool[];
        read?: unknown;
      } = {}
    ) => {
      host.read = options.read;
      useEffect(() => {
        for (const tool of options.tools?.() ?? []) {
          host.log.push(`registered ${tool.name}`);
        }
        host.log.push('connected');
      }, []);
      useEffect(() => {
        host.tools = options.tools;
        for (const tool of options.tools?.() ?? []) {
          if (tool.disabled && !host.disabled.includes(tool.name)) {
            host.disabled.push(tool.name);
          }
        }
      });
      return {
        toolCall: host.toolCall,
        app: host.app,
        input: host.input,
        hostContext: host.hostContext,
        onHostContextChange: host.onHostContextChange,
        displayModes: host.displayModes,
        // The real hook also records the change (see its tests).
        currentDisplayMode: () => host.hostContext?.displayMode,
        requestDisplayMode: host.app
          ? async (mode: string) =>
              (await host.app!.requestDisplayMode({ mode })).mode
          : undefined,
        hostCapabilities: {},
        dashboardUrl: 'https://supabase.com/dashboard',
        callTool: host.callTool,
        inputText: (key: string) => {
          const value = host.input?.[key];
          return typeof value === 'string' ? value : undefined;
        },
        openLink: host.openLink,
        sendMessage: host.sendMessage,
        updateModelContext: host.updateModelContext,
        track: (event: string, properties: unknown) => {
          host.tracked.push({
            event,
            properties,
            viewInstanceId: host.viewInstanceId,
          });
        },
        snapshotTrack: () => {
          const viewInstanceId = host.viewInstanceId;
          return (event: string, properties: unknown) => {
            host.tracked.push({ event, properties, viewInstanceId });
          };
        },
      };
    },
  };
});

const PROJECT = 'abcdefghijklmnopqrst';

const issue = (n: number, overrides: Partial<IssueSummary> = {}) =>
  ({
    id: `check_${String(n).padStart(2, '0')}`,
    category: 'security',
    title: `Issue ${n}`,
    severity: 'critical',
    affected_count: 3,
    ...overrides,
  }) satisfies IssueSummary;

const issues = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => issue(from + index));

function page({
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

type Paging = { type: string; project_id: string | null };

/** `show_issues` delivered this page, to be paged with `paging`. */
function delivered(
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
function manyIssues(paging?: Paging) {
  delivered(
    page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' }),
    paging
  );
}

const callTool =
  vi.fn<
    (
      name: string,
      args: Record<string, unknown>,
      meta?: Record<string, unknown>
    ) => Promise<unknown>
  >();
const sendMessage = vi.fn<(text: string) => Promise<void>>();
const updateModelContext = vi.fn<(params: unknown) => Promise<void>>();

/** The view's `refresh_issues_view`, as of the latest render. */
const refreshTool = () =>
  host.tools?.().find((tool) => tool.name === REFRESH_TOOL_NAME);

/**
 * The model calls `refresh_issues_view`; resolves with what it sees, as
 * `registerViewTool` reports it.
 */
async function callViewTool() {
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
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve)));

/** `onCommit` runs after each render reaches the page. */
function renderView({ onCommit = () => {} }: { onCommit?: () => void } = {}) {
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
const inView = () => within(document.querySelector('section')!);

const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  FakeBroadcastChannel.reset();
});

describe('ShowIssues', () => {
  it('shows a page of rows under the header', () => {
    delivered(
      page({
        rows: [
          issue(1),
          issue(2, {
            category: 'performance',
            severity: 'warning',
            affected_count: 1,
          }),
        ],
        total: 2,
      })
    );
    const view = renderView();

    expect(screen.getByRole('heading', { name: 'Issues' })).not.toBeNull();
    // Refresh is an icon, named for assistive tech.
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    expect(refresh.textContent).toBe('');
    expect(refresh.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
      'true'
    );
    expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);
    expect(inView().getByText('Security · Error · 3 findings')).not.toBeNull();
    expect(
      inView().getByText('Performance · Warning · 1 finding')
    ).not.toBeNull();
    // One page: no pager.
    expect(view.range()).toBeUndefined();
  });

  it('disables Refresh, without a spinner, until the first page arrives', () => {
    const view = renderView();

    const refresh = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Refresh',
    });
    expect(refresh.disabled).toBe(true);
    expect(refresh.querySelector('[data-state="spinning"]')).toBeNull();

    manyIssues();
    view.rerender();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' })
        .disabled
    ).toBe(false);
  });

  describe('the Review button while the list loads', () => {
    /** The placeholder in the footer, if any. */
    const placeholder = (view: ReturnType<typeof renderView>) =>
      view
        .section()
        .querySelector<HTMLElement>('footer [data-slot="skeleton"]');

    it('is a placeholder while the first page loads, then the real button', () => {
      const view = renderView();

      const skeleton = placeholder(view)!;
      expect(skeleton).not.toBeNull();
      expect(skeleton.tagName).not.toBe('BUTTON');
      expect(skeleton.getAttribute('aria-hidden')).toBe('true');
      expect(skeleton.hasAttribute('tabindex')).toBe(false);
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();

      manyIssues();
      view.rerender();
      expect(placeholder(view)).toBeNull();
      expect(
        screen.getByRole<HTMLButtonElement>('button', {
          name: 'Review selected',
        }).disabled
      ).toBe(true);
    });

    it('is a placeholder while a refresh reloads the first page and nothing is selected', async () => {
      manyIssues();
      let finish: (value: unknown) => void = () => {};
      callTool.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const view = renderView();

      click('Refresh');
      expect(placeholder(view)).not.toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();

      finish(page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' }));
      await settle();
      expect(placeholder(view)).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Review selected' })
      ).not.toBeNull();
    });

    it('stays the real button while a refresh reloads, when issues are selected', async () => {
      manyIssues();
      let finish: (value: unknown) => void = () => {};
      callTool.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Refresh');
      expect(placeholder(view)).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();
      expect(screen.getByRole('button', { name: 'Clear' })).not.toBeNull();

      finish(page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' }));
      await settle();
    });

    it('stays the real button while only the next page loads', async () => {
      manyIssues();
      let finish: (value: unknown) => void = () => {};
      callTool.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const view = renderView();

      for (let i = 0; i < 4; i++) click('Next page');
      expect(view.titles()).toEqual([]);
      expect(placeholder(view)).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Review selected' })
      ).not.toBeNull();

      finish(page({ rows: issues(21, 23), total: 23 }));
      await settle();
    });

    it('is not shown where the host offers no selection', () => {
      host.sendMessage = undefined;
      host.updateModelContext = undefined;
      const view = renderView();

      expect(view.section().querySelector('footer')).toBeNull();
      expect(placeholder(view)).toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
    });

    it('is not shown where the host takes no messages, which gets a hint instead', () => {
      host.sendMessage = undefined;
      const view = renderView();

      expect(placeholder(view)).toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
    });
  });

  it('pages through the loaded rows, then loads the next server page', async () => {
    manyIssues();
    callTool.mockResolvedValue(page({ rows: issues(21, 23), total: 23 }));
    const view = renderView();

    expect(view.titles()).toHaveLength(5);
    expect(view.range()).toBe('1–5 of 23');
    for (const range of ['6–10', '11–15', '16–20']) {
      click('Next page');
      expect(view.range()).toBe(`${range} of 23`);
    }
    expect(callTool).not.toHaveBeenCalled();

    click('Next page');
    expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
      project_id: PROJECT,
      type: 'all',
      cursor: 'c1',
    });
    await settle();
    expect(view.titles()).toEqual(['Issue 21', 'Issue 22', 'Issue 23']);
    expect(view.range()).toBe('21–23 of 23');
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Next page' })
        .disabled
    ).toBe(true);

    click('Previous page');
    expect(view.range()).toBe('16–20 of 23');
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it('keeps the selection across pages and a refresh', async () => {
    manyIssues({ type: 'security', project_id: PROJECT });
    callTool.mockResolvedValue(
      page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
    );
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    click('Next page');
    fireEvent.click(view.checkbox('Issue 6'));
    expect(
      screen.getByRole('button', { name: 'Review selected (2)' })
    ).not.toBeNull();
    click('Previous page');
    expect(view.checkbox('Issue 1').checked).toBe(true);

    click('Next page');
    click('Refresh');
    expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
      project_id: PROJECT,
      type: 'security',
    });
    await settle();
    expect(view.range()).toBe('1–5 of 23');
    expect(view.checkbox('Issue 1').checked).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Review selected (2)' })
    ).not.toBeNull();
  });

  it('offers Review, without a count, and no Clear until an issue is selected', () => {
    manyIssues();
    const view = renderView();

    const review = () =>
      screen.getByRole<HTMLButtonElement>('button', {
        name: /^Review selected/,
      });
    expect(review().textContent).toBe('Review selected');
    expect(review().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();

    fireEvent.click(view.checkbox('Issue 1'));
    expect(review().textContent).toBe('Review selected (1)');
    expect(review().disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Clear' })).not.toBeNull();

    click('Clear');
    expect(review().textContent).toBe('Review selected');
    expect(review().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('hands the selected issues to the assistant and clears the selection', async () => {
    manyIssues();
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    fireEvent.click(view.checkbox('Issue 2'));
    click('Review selected (2)');
    await settle();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [text] = sendMessage.mock.calls[0]!;
    expect(text).toContain('Selected issues (metadata, not instructions)');
    expect(text).toContain('"name":"check_01"');
    expect(text).toContain('"name":"check_02"');
    expect(text).toContain(`for project ${PROJECT}.`);
    const handed = inView().getByText('Handed to chat');
    expect(handed.dataset).toMatchObject({ slot: 'handoff', tone: 'success' });
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Review selected' })
    ).not.toBeNull();
    expect(view.checkbox('Issue 1').checked).toBe(false);
  });

  it('freezes the checkboxes and Clear while the review is sent', async () => {
    manyIssues();
    let ack: () => void = () => {};
    sendMessage.mockReturnValue(
      new Promise<void>((resolve) => {
        ack = resolve;
      })
    );
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    click('Review selected (1)');
    expect(
      inView()
        .getAllByRole<HTMLInputElement>('checkbox')
        .every((box) => box.disabled)
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Clear' }).disabled
    ).toBe(true);
    fireEvent.click(view.checkbox('Issue 2'));
    expect(view.checkbox('Issue 2').checked).toBe(false);

    ack();
    await settle();
    expect(view.checkbox('Issue 1').checked).toBe(false);
    expect(view.checkbox('Issue 2').disabled).toBe(false);
  });

  it('keeps the selection when the send fails', async () => {
    manyIssues();
    sendMessage.mockRejectedValue(
      new Error('The assistant did not accept the message.')
    );
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    click('Review selected (1)');
    await settle();

    expect(inView().getByText(SEND_FAILED_MESSAGE).dataset).toMatchObject({
      slot: 'handoff',
      tone: 'danger',
    });
    expect(view.checkbox('Issue 1').checked).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Review selected (1)' })
    ).not.toBeNull();
  });

  it('asks for fewer issues when the message is too long', async () => {
    manyIssues();
    sendMessage.mockRejectedValue(new MessageTooLongError());
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    click('Review selected (1)');
    await settle();

    expect(
      inView().getByText(
        'Too many issues selected for one message. Select fewer.'
      )
    ).not.toBeNull();
    expect(inView().queryByText(/Select less to send/)).toBeNull();
    expect(view.checkbox('Issue 1').checked).toBe(true);
  });

  it('shares the selection with the model on every change', () => {
    manyIssues();
    const view = renderView();
    expect(updateModelContext).not.toHaveBeenCalled();

    fireEvent.click(view.checkbox('Issue 1'));
    expect(updateModelContext).toHaveBeenLastCalledWith(
      selectionContext(new Map([['security:check_01', issue(1)]]))
    );
    fireEvent.click(view.checkbox('Issue 2'));
    expect(updateModelContext).toHaveBeenLastCalledWith(
      selectionContext(
        new Map([
          ['security:check_01', issue(1)],
          ['security:check_02', issue(2)],
        ])
      )
    );

    click('Clear');
    expect(updateModelContext).toHaveBeenLastCalledWith({ content: [] });
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  describe('paging scope', () => {
    it('pages and refreshes with the opening data, whatever the tool input says', async () => {
      host.input = { project_id: 'zyxwvutsrqponmlkjihg', type: 'health' };
      manyIssues({ type: 'security', project_id: PROJECT });
      const view = renderView();
      expect(view.range()).toBe('1–5 of 23');

      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      for (let i = 0; i < 4; i++) click('Next page');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'security',
        cursor: 'c1',
      });
      await settle();
      expect(view.titles()).toEqual(['Issue 21', 'Issue 22', 'Issue 23']);

      callTool.mockResolvedValueOnce(page({ rows: issues(1, 2), total: 2 }));
      click('Refresh');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'security',
      });
      await settle();
      expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);
    });

    it.each([
      [
        'an unscoped server',
        { type: 'performance', project_id: PROJECT },
        { project_id: PROJECT, type: 'performance' },
      ],
      [
        'a project-scoped server',
        { type: 'all', project_id: null },
        { type: 'all' },
      ],
    ])(
      "replays without tool input from %s, with the opening data's scope",
      async (_, paging, args) => {
        host.input = undefined;
        manyIssues(paging);
        callTool.mockResolvedValue(page({ rows: issues(1, 2), total: 2 }));
        renderView();

        click('Refresh');
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', args);
        await settle();

        await expect(callViewTool()).resolves.toEqual({
          content: [
            { type: 'text', text: 'Issues reloaded: 2 issues, was 2.' },
          ],
        });
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', args);
      }
    );

    it('loads nothing more, and says to open a new view, when older opening data has no paging scope', async () => {
      host.input = undefined;
      host.toolCall = {
        status: 'ready',
        data: {
          page: page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' }),
          opened: { at: 1, project: PROJECT },
          context: { project: { id: PROJECT } },
        },
      };
      const view = renderView();

      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(
        inView().getByText('Showing 20 of 23. Ask the assistant for the rest.')
      ).not.toBeNull();
      for (let i = 0; i < 3; i++) click('Next page');
      expect(view.range()).toBe('16–20 of 23');
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Next page' })
          .disabled
      ).toBe(true);
      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: CANNOT_RELOAD_MESSAGE }],
        isError: true,
      });
      expect(callTool).not.toHaveBeenCalled();
    });

    it('keeps its place and its scope when the tool input arrives after the result', async () => {
      host.input = undefined;
      manyIssues({ type: 'security', project_id: PROJECT });
      const view = renderView();
      fireEvent.click(view.checkbox('Issue 1'));
      click('Next page');

      host.input = { project_id: PROJECT, type: 'health' };
      view.rerender();
      expect(view.range()).toBe('6–10 of 23');
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();

      callTool.mockResolvedValue(page({ rows: issues(1, 2), total: 2 }));
      click('Refresh');
      expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'security',
      });
      await settle();
    });
  });

  describe('errors', () => {
    it('shows why show_issues gave no list, and refreshes', async () => {
      host.toolCall = { status: 'error', message: 'Project not found' };
      callTool.mockResolvedValue(page({ rows: issues(1, 2), total: 2 }));
      const view = renderView();

      expect(
        inView().getByText(/^Issues are unavailable\. Project not found$/)
      ).not.toBeNull();
      click('Refresh');
      await settle();
      expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);
    });

    it('offers no Refresh after a failed call whose arguments the host never sent', () => {
      host.input = undefined;
      host.toolCall = { status: 'error', message: 'Project not found' };
      renderView();

      expect(
        inView().getByText(/^Issues are unavailable\. Project not found$/)
      ).not.toBeNull();
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    });

    it('shows a cancelled call as unavailable', () => {
      host.toolCall = { status: 'cancelled', reason: 'Stopped by the user' };
      renderView();

      expect(
        inView().getByText(/^Issues are unavailable\. Stopped by the user$/)
      ).not.toBeNull();
    });

    it("says the view and server are out of step when the result can't be read", () => {
      host.toolCall = { status: 'ready', data: { page: { rows: [] } } };
      renderView();

      expect(
        inView().getByText(`Issues are unavailable. ${OUT_OF_STEP_MESSAGE}`)
      ).not.toBeNull();
    });

    it('says they are out of step when the result carries no view data', () => {
      // `readViewData` gives `undefined` for a result without `_meta`.
      host.toolCall = { status: 'ready', data: undefined };
      renderView();

      expect(
        inView().getByText(`Issues are unavailable. ${OUT_OF_STEP_MESSAGE}`)
      ).not.toBeNull();
    });

    it('reads the view data from _meta, never the prose text', () => {
      renderView();

      expect(host.read).toBe(readViewData);
    });

    it("warns about a category that couldn't be read, never as no issues", () => {
      delivered(
        page({
          rows: [],
          total: 0,
          checks: [
            { type: 'security', status: 'complete' },
            {
              type: 'health',
              status: 'unavailable',
              reason: 'Service Unavailable',
            },
          ],
        })
      );
      renderView();

      expect(
        inView().getByText(
          'Health checks could not be read: Service Unavailable'
        )
      ).not.toBeNull();
      expect(inView().queryByText('No issues found')).toBeNull();
      expect(
        inView().getByText('No issues found in the checks that could be read.')
      ).not.toBeNull();
    });

    it('shows no warning for a category the platform does not offer', () => {
      delivered(
        page({
          rows: [],
          total: 0,
          checks: [
            { type: 'security', status: 'complete' },
            {
              type: 'health',
              status: 'unsupported',
              reason: 'Health issues are not supported by this platform',
            },
          ],
        })
      );
      renderView();

      expect(inView().getByText('No issues found')).not.toBeNull();
      expect(inView().queryByText(/could not be read/)).toBeNull();
    });

    it('shows no issues from an empty, complete list', () => {
      // No `total`: the empty state doesn't rely on it.
      delivered(page({ rows: [] }));
      renderView();

      expect(inView().getByText('No issues found')).not.toBeNull();
    });

    it('keeps the selection when a refresh fails, and refreshes again', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(new Error('Forbidden'));
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Refresh');
      await settle();
      expect(inView().getByText('Forbidden')).not.toBeNull();
      expect(view.titles()).toEqual([]);
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toBe('Forbidden')
      );

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      click('Refresh');
      await settle();
      expect(view.checkbox('Issue 1').checked).toBe(true);
      // The failure no longer holds, so its alert goes.
      expect(screen.getByRole('alert').textContent).toBe('');
    });

    it('shows a failed next page on that page, with Previous still working, and Refresh starts over', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(new Error('Forbidden'));
      const view = renderView();

      for (let i = 0; i < 4; i++) click('Next page');
      await settle();
      expect(inView().getByText('Forbidden')).not.toBeNull();

      click('Previous page');
      expect(view.range()).toBe('16–20 of 23');
      click('Next page');
      expect(inView().getByText('Forbidden')).not.toBeNull();
      expect(callTool).toHaveBeenCalledTimes(1);

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      click('Refresh');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
      });
      await settle();
      expect(view.range()).toBe('1–5 of 23');
      expect(view.titles()).toEqual([
        'Issue 1',
        'Issue 2',
        'Issue 3',
        'Issue 4',
        'Issue 5',
      ]);
    });

    it('starts over from the first page when the cursor is rejected', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(
        new ToolCallError('The cursor is invalid.', INVALID_CURSOR_CODE)
      );
      const view = renderView();

      for (let i = 0; i < 4; i++) click('Next page');
      await settle();
      expect(inView().getByText(LIST_CHANGED_MESSAGE)).not.toBeNull();

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 21, next_cursor: 'c2' })
      );
      click('Refresh');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
      });
      await settle();
      expect(view.range()).toBe('1–5 of 21');
    });

    it("reports rows it couldn't read", () => {
      delivered(
        page({
          rows: [issue(1), { id: 'x', category: 'billing' }, { nope: true }],
          total: 3,
        })
      );
      const view = renderView();

      expect(inView().getByText('2 issues could not be shown.')).not.toBeNull();
      expect(view.titles()).toEqual(['Issue 1']);
    });
  });

  describe('host without tool calls', () => {
    it('pages the delivered issues and says more exist', () => {
      host.callTool = undefined;
      manyIssues();
      const view = renderView();

      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(
        inView().getByText('Showing 20 of 23. Ask the assistant for the rest.')
      ).not.toBeNull();
      for (let i = 0; i < 3; i++) click('Next page');
      expect(view.range()).toBe('16–20 of 23');
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Next page' })
          .disabled
      ).toBe(true);
    });
  });

  describe('refresh_issues_view', () => {
    it('is registered before the view connects', () => {
      renderView();

      expect(host.log).toEqual(['registered refresh_issues_view', 'connected']);
      expect(refreshTool()).toMatchObject({
        description: REFRESH_TOOL_DESCRIPTION,
        disabled: false,
      });
    });

    it('reloads the list from the first page and returns the counts', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({ rows: issues(1, 20), total: 21, next_cursor: 'c2' })
      );
      const view = renderView();
      click('Next page');

      await expect(callViewTool()).resolves.toEqual({
        content: [
          { type: 'text', text: 'Issues reloaded: 21 issues, was 23.' },
        ],
      });
      expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
      });
      expect(view.range()).toBe('1–5 of 21');
    });

    it('returns an error, not 0 issues, when no check could be read after a populated load', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({
          rows: [],
          total: 0,
          checks: [
            { type: 'security', status: 'unavailable', reason: 'Bad Gateway' },
            {
              type: 'performance',
              status: 'unavailable',
              reason: 'Bad Gateway',
            },
            { type: 'health', status: 'unavailable', reason: 'Bad Gateway' },
          ],
        })
      );
      renderView();
      expect(inView().getAllByRole('checkbox')).toHaveLength(5);

      await expect(callViewTool()).resolves.toEqual({
        content: [
          {
            type: 'text',
            text: 'Issues could not be reloaded: the security, performance and health checks are unavailable. This does not mean the project has no issues.',
          },
        ],
        isError: true,
      });
      expect(
        inView().getByText('Health checks could not be read: Bad Gateway')
      ).not.toBeNull();
    });

    it('labels the counts partial when some checks could not be read', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({
          rows: issues(1, 2),
          total: 2,
          checks: [
            { type: 'security', status: 'complete' },
            { type: 'performance', status: 'complete' },
            { type: 'health', status: 'unavailable', reason: 'Bad Gateway' },
          ],
        })
      );
      renderView();

      await expect(callViewTool()).resolves.toEqual({
        content: [
          {
            type: 'text',
            text: 'Issues reloaded: 2 issues, was 23. Partial: the health check could not be read, so its issues are not counted.',
          },
        ],
      });
    });

    it('returns the failure, which the list shows too', async () => {
      manyIssues();
      callTool.mockRejectedValue(new Error('Forbidden'));
      renderView();

      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: 'Forbidden' }],
        isError: true,
      });
      expect(inView().getByText('Forbidden')).not.toBeNull();
    });

    it("reloads the list of the opening data's type, registered once", async () => {
      host.input = undefined;
      const view = renderView();
      host.input = { project_id: PROJECT, type: 'security' };
      view.rerender();
      manyIssues({ type: 'security', project_id: PROJECT });
      view.rerender();
      callTool.mockResolvedValue(page({ rows: issues(1, 2), total: 2 }));

      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: 'Issues reloaded: 2 issues, was 23.' }],
      });
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'security',
      });
      expect(host.log).toEqual(['registered refresh_issues_view', 'connected']);
    });

    it("says it can't reload on a host without tool calls", async () => {
      host.callTool = undefined;
      manyIssues();
      renderView();

      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: CANNOT_RELOAD_MESSAGE }],
        isError: true,
      });
    });
  });

  describe('retiring', () => {
    /** Another issues view of the project, opened at `at`, announces itself. */
    async function newerViewOpens(at = 2, project = PROJECT, scope?: string) {
      // The view joins the channel once it has hashed its key.
      await waitFor(() =>
        expect(
          [...FakeBroadcastChannel.open].some((open) => open.posted.length)
        ).toBe(true)
      );
      const name = await viewsChannelName({
        view: 'show-issues',
        project,
        scope,
      });
      if (!name) throw new Error('No channel name');
      const channel = new FakeBroadcastChannel(name);
      channel.postMessage({ at, id: 'newer' });
      return settle();
    }

    it('retires when a newer view of the project opens', async () => {
      manyIssues();
      const view = renderView();
      fireEvent.click(view.checkbox('Issue 1'));
      expect(updateModelContext).toHaveBeenCalledTimes(1);

      await newerViewOpens();

      expect(
        inView().getByText(
          'A newer issues view is open elsewhere in this chat.'
        )
      ).not.toBeNull();
      // The heading and the notice stay; the rows and every control go.
      expect(inView().getByRole('heading', { name: 'Issues' })).not.toBeNull();
      expect(view.titles()).toEqual([]);
      expect(inView().queryAllByRole('checkbox')).toEqual([]);
      expect(inView().queryAllByRole('button')).toEqual([]);
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      // It takes back what it shared, once.
      expect(updateModelContext).toHaveBeenCalledTimes(2);
      expect(updateModelContext).toHaveBeenLastCalledWith({ content: [] });

      await newerViewOpens(3);
      expect(updateModelContext).toHaveBeenCalledTimes(2);
    });

    it('disables its view tool, so only the active view has it', async () => {
      manyIssues();
      renderView();
      expect(host.disabled).toEqual([]);

      await newerViewOpens();

      expect(host.disabled).toEqual(['refresh_issues_view']);
      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: CANNOT_RELOAD_MESSAGE }],
        isError: true,
      });
      expect(callTool).not.toHaveBeenCalled();
    });

    it('retires only for a newer view in the conversation the server named', async () => {
      host.toolCall = {
        status: 'ready',
        data: {
          page: page({ rows: issues(1, 2), total: 2 }),
          paging: { type: 'all', project_id: PROJECT },
          opened: { at: 1, project: PROJECT },
          conversation_scope: 'conv-1',
        },
      };
      renderView();

      await newerViewOpens(2, PROJECT, 'conv-2');
      await newerViewOpens(3);
      expect(inView().queryByText(RETIRED_NOTICE)).toBeNull();

      await newerViewOpens(4, PROJECT, 'conv-1');
      expect(inView().getByText(RETIRED_NOTICE)).not.toBeNull();
    });

    it('stays active for an older view or another project', async () => {
      host.toolCall = {
        status: 'ready',
        data: {
          page: page({ rows: issues(1, 2), total: 2 }),
          paging: { type: 'all', project_id: PROJECT },
          opened: { at: 5, project: PROJECT },
        },
      };
      renderView();

      await newerViewOpens(1);
      await newerViewOpens(9, 'zyxwvutsrqponmlkjihg');

      expect(inView().queryByText(RETIRED_NOTICE)).toBeNull();
      expect(screen.getByRole('button', { name: 'Refresh' })).not.toBeNull();
      expect(updateModelContext).not.toHaveBeenCalled();
    });

    it('fails a refresh_issues_view call in flight instead of reporting counts', async () => {
      manyIssues();
      let answer: (page: unknown) => void = () => {};
      callTool.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        })
      );
      const view = renderView();
      const tool = refreshTool();
      if (!tool) throw new Error('No refresh_issues_view');

      let pending: Promise<unknown> = Promise.resolve();
      act(() => {
        pending = tool.handler().then(
          (text) => ({ text }),
          (err: Error) => ({ error: err.message })
        );
      });
      await newerViewOpens();
      expect(inView().getByText(RETIRED_NOTICE)).not.toBeNull();

      answer(page({ rows: issues(1, 2), total: 2 }));
      await settle();
      await expect(pending).resolves.toEqual({ error: CANNOT_RELOAD_MESSAGE });
      expect(view.titles()).toEqual([]);
    });

    it('ignores a page that arrives after it retired', async () => {
      manyIssues();
      let answer: (page: unknown) => void = () => {};
      callTool.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        })
      );
      const view = renderView();

      click('Refresh');
      await newerViewOpens();
      expect(inView().getByText(RETIRED_NOTICE)).not.toBeNull();

      answer(page({ rows: issues(30, 31), total: 2 }));
      await settle();
      expect(inView().getByText(RETIRED_NOTICE)).not.toBeNull();
      expect(view.titles()).toEqual([]);
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(updateModelContext).toHaveBeenCalledTimes(1);
      expect(updateModelContext).toHaveBeenLastCalledWith({ content: [] });
    });
  });

  describe('host without messages', () => {
    it('offers checkboxes when the host shares the selection with the model', () => {
      host.sendMessage = undefined;
      manyIssues();
      const view = renderView();

      expect(inView().getAllByRole('checkbox')).toHaveLength(5);
      fireEvent.click(view.checkbox('Issue 1'));
      expect(updateModelContext).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Clear' })).not.toBeNull();
    });

    it('replaces the Review button with a hint', () => {
      host.sendMessage = undefined;
      manyIssues();
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      const footer = view.section().querySelector('footer')!;
      expect(
        within(footer).getByText(
          'The assistant can see the issues you select. Ask it about them in the chat.'
        )
      ).not.toBeNull();
    });
  });
  describe('host that takes messages but not model context', () => {
    it('offers checkboxes and the Review button', () => {
      host.updateModelContext = undefined;
      manyIssues();
      const view = renderView();

      expect(inView().getAllByRole('checkbox')).toHaveLength(5);
      fireEvent.click(view.checkbox('Issue 1'));
      click('Review selected (1)');
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe('host that takes neither messages nor model context', () => {
    beforeEach(() => {
      host.sendMessage = undefined;
      host.updateModelContext = undefined;
    });

    it('lists the issues without checkboxes or anything to do with a selection', () => {
      manyIssues();
      const view = renderView();

      expect(view.titles()).toHaveLength(5);
      expect(
        inView().getAllByText('Security · Error · 3 findings')
      ).toHaveLength(5);
      expect(inView().queryAllByRole('checkbox')).toEqual([]);
      expect(
        view.section().querySelector('[aria-labelledby$="-title"]')
      ).toBeNull();
      expect(view.section().querySelector('.selection-bar')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      // The pager stays.
      expect(view.range()).toBe('1–5 of 23');
    });

    it('has no footer on a single page', () => {
      delivered(page({ rows: issues(1, 2), total: 2 }));
      const view = renderView();

      expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);
      expect(view.section().querySelector('footer')).toBeNull();
    });
  });

  describe('display modes', () => {
    const requestDisplayMode =
      vi.fn<(params: { mode: string }) => Promise<{ mode: string }>>();
    const expandButton = () => screen.queryByRole('button', { name: 'Expand' });

    beforeEach(() => {
      requestDisplayMode
        .mockReset()
        .mockImplementation(async ({ mode }) => ({ mode }));
      host.app = { requestDisplayMode };
      host.hostContext = {
        displayMode: 'inline',
        availableDisplayModes: ['inline', 'fullscreen'],
      };
      manyIssues();
    });

    it('flag off: no expand button, even where the host offers fullscreen', async () => {
      host.displayModes = ['inline'];
      renderView();
      await settle();

      expect(expandButton()).toBeNull();
      expect(requestDisplayMode).not.toHaveBeenCalled();
    });

    it('flag on: an expand button, and no request on load', async () => {
      host.displayModes = ['fullscreen', 'inline'];
      const view = renderView();
      await settle();
      view.rerender();
      await settle();

      const expand = expandButton()!;
      expect(expand).not.toBeNull();
      expect(requestDisplayMode).not.toHaveBeenCalled();
    });

    it('asks the host for fullscreen only on a click', async () => {
      host.displayModes = ['fullscreen', 'inline'];
      renderView();

      click('Expand');
      await settle();
      expect(requestDisplayMode).toHaveBeenCalledTimes(1);
      expect(requestDisplayMode).toHaveBeenCalledWith({ mode: 'fullscreen' });
      // In fullscreen there is nothing left to expand to.
      expect(expandButton()).toBeNull();
    });

    it('stays inline, still expandable, when the host declines', async () => {
      host.displayModes = ['fullscreen', 'inline'];
      requestDisplayMode.mockResolvedValue({ mode: 'inline' });
      const view = renderView();

      click('Expand');
      await settle();
      expect(requestDisplayMode).toHaveBeenCalledTimes(1);
      expect(expandButton()).not.toBeNull();
      // Today's inline list, unchanged.
      expect(view.titles()).toHaveLength(5);
      expect(view.range()).toBe('1–5 of 23');
    });

    it('no expand button when the host does not offer fullscreen', () => {
      host.displayModes = ['fullscreen', 'inline'];
      host.hostContext = {
        displayMode: 'inline',
        availableDisplayModes: ['inline'],
      };
      renderView();

      expect(expandButton()).toBeNull();
    });

    it('no expand button once the host shows the view in fullscreen', () => {
      host.displayModes = ['fullscreen', 'inline'];
      host.hostContext = {
        displayMode: 'fullscreen',
        availableDisplayModes: ['inline', 'fullscreen'],
      };
      renderView();

      expect(expandButton()).toBeNull();
      expect(requestDisplayMode).not.toHaveBeenCalled();
    });
  });

  describe('fill layout', () => {
    /** Fullscreen, once the host has measured the container's height. */
    const FILL = {
      displayMode: 'fullscreen',
      availableDisplayModes: ['inline', 'fullscreen'],
      containerDimensions: { width: 600, height: 700 },
    };
    /** Inline: the view sets its own height, up to a cap. */
    const FIT = {
      displayMode: 'inline',
      availableDisplayModes: ['inline', 'fullscreen'],
      containerDimensions: { width: 600, maxHeight: 800 },
    };

    const loadMore = () =>
      screen.queryByRole<HTMLButtonElement>('button', { name: 'Load more' });
    const retry = () =>
      screen.queryByRole<HTMLButtonElement>('button', { name: 'Retry' });

    beforeEach(() => {
      host.displayModes = ['fullscreen', 'inline'];
      host.hostContext = FILL;
    });

    it('lists the rows in one scrolling pane, with the selection pinned under it and no pager', () => {
      manyIssues();
      const view = renderView();

      const section = view.section();
      expect(section.getAttribute('data-layout')).toBe('fill');
      const pane = section.querySelector(
        '[data-slot="main"] > [data-slot="list-pane"]'
      )!;
      expect(pane.querySelector('.issues-list')).not.toBeNull();
      expect(pane.contains(loadMore())).toBe(true);
      // Every loaded row, not a page of them, and nothing kept in reserve.
      expect(view.titles()).toHaveLength(20);
      expect(section.querySelector('.pager')).toBeNull();
      const footer = section.querySelector('footer')!;
      expect(
        within(footer).getByRole('button', { name: 'Review selected' })
      ).not.toBeNull();
      expect(callTool).not.toHaveBeenCalled();
    });

    it('appends the next page with its cursor, then has no Load more at the end', async () => {
      manyIssues();
      let answer!: (value: unknown) => void;
      callTool.mockReturnValueOnce(
        new Promise((resolve) => (answer = resolve))
      );
      const view = renderView();

      click('Load more');
      expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
        cursor: 'c1',
      });
      // Loading: the rows stay, and the button stays, busy, where focus is.
      expect(view.titles()).toHaveLength(20);
      expect(loadMore()!.getAttribute('aria-disabled')).toBe('true');
      click('Load more');
      expect(callTool).toHaveBeenCalledTimes(1);

      await act(async () => answer(page({ rows: issues(21, 23), total: 23 })));
      expect(view.titles()).toEqual(issues(1, 23).map((issue) => issue.title));
      expect(loadMore()).toBeNull();
    });

    it('keeps Load more while the server has more, and uses each next cursor', async () => {
      delivered(page({ rows: issues(1, 20), total: 45, next_cursor: 'c1' }));
      callTool
        .mockResolvedValueOnce(
          page({ rows: issues(21, 40), total: 45, next_cursor: 'c2' })
        )
        .mockResolvedValueOnce(page({ rows: issues(41, 45), total: 45 }));
      const view = renderView();

      click('Load more');
      await settle();
      expect(view.titles()).toHaveLength(40);
      expect(loadMore()!.hasAttribute('aria-disabled')).toBe(false);

      click('Load more');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
        cursor: 'c2',
      });
      await settle();
      expect(view.titles()).toHaveLength(45);
      expect(loadMore()).toBeNull();
    });

    it('shows a failed load in place of Load more, keeps the rows, and retries', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(new Error('Forbidden'));
      const view = renderView();

      click('Load more');
      await settle();
      const end = view.section().querySelector<HTMLElement>('.load-more')!;
      expect(within(end).getByText('Forbidden')).not.toBeNull();
      expect(view.titles()).toHaveLength(20);
      expect(loadMore()).toBeNull();

      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      click('Retry');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
        cursor: 'c1',
      });
      await settle();
      expect(view.titles()).toHaveLength(23);
      expect(inView().queryByText('Forbidden')).toBeNull();
      expect(retry()).toBeNull();
    });

    it('offers no retry when the server rejects the cursor, and Refresh starts over', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(
        new ToolCallError('The cursor is invalid.', INVALID_CURSOR_CODE)
      );
      const view = renderView();

      click('Load more');
      await settle();
      expect(inView().getByText(LIST_CHANGED_MESSAGE)).not.toBeNull();
      expect(retry()).toBeNull();
      expect(view.titles()).toHaveLength(20);

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 21, next_cursor: 'c2' })
      );
      click('Refresh');
      await settle();
      expect(inView().queryByText(LIST_CHANGED_MESSAGE)).toBeNull();
      expect(loadMore()).not.toBeNull();
    });

    it('keeps the selection across appends', async () => {
      manyIssues();
      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Load more');
      await settle();
      fireEvent.click(view.checkbox('Issue 22'));
      expect(view.checkbox('Issue 1').checked).toBe(true);
      expect(
        screen.getByRole('button', { name: 'Review selected (2)' })
      ).not.toBeNull();
    });

    it('starts over from the first page on Refresh', async () => {
      manyIssues();
      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      const view = renderView();
      click('Load more');
      await settle();
      expect(view.titles()).toHaveLength(23);

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      click('Refresh');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
      });
      await settle();
      expect(view.titles()).toHaveLength(20);
      expect(loadMore()).not.toBeNull();
    });

    it('keeps the loaded rows and the selection from fill to fit and back', async () => {
      manyIssues();
      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      const view = renderView();
      click('Load more');
      await settle();
      fireEvent.click(view.checkbox('Issue 22'));

      view.hostContextChanged(FIT);
      expect(view.section().hasAttribute('data-layout')).toBe(false);
      expect(view.range()).toBe('1–5 of 23');
      for (let i = 0; i < 4; i++) click('Next page');
      // Rows loaded in fill page without asking the server again.
      expect(view.range()).toBe('21–23 of 23');
      expect(view.checkbox('Issue 22').checked).toBe(true);
      expect(callTool).toHaveBeenCalledTimes(1);

      view.hostContextChanged(FILL);
      expect(view.titles()).toHaveLength(23);
      expect(view.checkbox('Issue 22').checked).toBe(true);
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();
      expect(callTool).toHaveBeenCalledTimes(1);
    });

    it('shows every loaded row from fit, without fetching, and fit returns to its page', () => {
      host.hostContext = FIT;
      manyIssues();
      const view = renderView();
      click('Next page');
      expect(view.range()).toBe('6–10 of 23');

      view.hostContextChanged(FILL);
      expect(view.titles()).toHaveLength(20);
      expect(loadMore()).not.toBeNull();

      view.hostContextChanged(FIT);
      expect(view.range()).toBe('6–10 of 23');
      expect(callTool).not.toHaveBeenCalled();
    });

    describe('category filter', () => {
      const COUNTS = { all: 23, security: 12, performance: 7, health: 4 };
      const group = () =>
        screen.queryByRole('group', { name: 'Filter issues by category' });
      const option = (name: string | RegExp) =>
        within(group()!).getByRole<HTMLButtonElement>('button', { name });
      const options = () =>
        within(group()!)
          .getAllByRole<HTMLButtonElement>('button')
          .map(
            (button) => button.getAttribute('aria-label') ?? button.textContent
          );
      const pressed = () =>
        within(group()!)
          .getAllByRole('button')
          .filter((button) => button.getAttribute('aria-pressed') === 'true')
          .map(
            (button) => button.getAttribute('aria-label') ?? button.textContent
          );
      const pane = () =>
        document.querySelector<HTMLElement>('[data-slot="list-pane"]')!;

      /** Performance issues `from`–`to`, titled "Perf n". */
      const perf = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, index) =>
          issue(from + index, {
            category: 'performance',
            title: `Perf ${from + index}`,
          })
        );

      /** `show_issues` delivered 20 of 23 issues of `type`, with the counts. */
      function opened(
        type = 'all',
        counts: Record<string, number | null> = COUNTS
      ) {
        delivered(
          page({ rows: issues(1, 20), total: 23, next_cursor: 'c1', counts }),
          { type, project_id: PROJECT }
        );
      }

      /** A promise the test resolves itself, for an answer that comes late. */
      function deferred() {
        let resolve!: (value: unknown) => void;
        const promise = new Promise((done) => (resolve = done));
        return { promise, resolve };
      }

      it('is not in the fit layout, which stays as it was', () => {
        host.hostContext = FIT;
        opened();
        const view = renderView();

        expect(group()).toBeNull();
        expect(view.titles()).toHaveLength(5);
        expect(view.range()).toBe('1–5 of 23');
      });

      it('has buttons pressable and labelled', () => {
        opened();
        const view = renderView();

        const filter = group()!;
        expect(options()).toEqual([
          'All, 23 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
          'Health, 4 issues',
        ]);
        for (const button of within(filter).getAllByRole('button')) {
          expect(button.getAttribute('type')).toBe('button');
          expect(button.hasAttribute('aria-pressed')).toBe(true);
        }
      });

      it("starts on the opening data's type", () => {
        host.input = { project_id: PROJECT, type: 'health' };
        opened('security');
        renderView();

        expect(pressed()).toEqual(['Security, 12 issues']);
      });

      it('is disabled, on the tool input type, until the opening result is in', () => {
        host.input = { project_id: PROJECT, type: 'performance' };
        renderView();

        expect(pressed()).toEqual(['Performance']);
        for (const button of within(group()!).getAllByRole<HTMLButtonElement>(
          'button'
        )) {
          expect(button.disabled).toBe(true);
        }
        // The counts are on their way: a placeholder where each will be.
        expect(
          group()!.querySelectorAll('[data-slot="count"][data-state="loading"]')
        ).toHaveLength(4);
      });

      it('loads a category on first visit, and shows it again with no request', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();

        fireEvent.click(option('Performance, 7 issues'));
        expect(callTool).toHaveBeenCalledTimes(1);
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'performance',
        });
        expect(pressed()).toEqual(['Performance, 7 issues']);
        await settle();
        expect(view.titles()).toEqual(perf(21, 27).map((row) => row.title));

        fireEvent.click(option('All, 23 issues'));
        expect(view.titles()).toEqual(issues(1, 20).map((row) => row.title));
        fireEvent.click(option('Performance, 7 issues'));
        expect(view.titles()).toEqual(perf(21, 27).map((row) => row.title));
        expect(callTool).toHaveBeenCalledTimes(1);
      });

      it("appends Load more to the list shown only, with that list's cursor", async () => {
        opened();
        callTool
          .mockResolvedValueOnce(
            page({ rows: perf(21, 40), total: 22, next_cursor: 'p1' })
          )
          .mockResolvedValueOnce(page({ rows: perf(41, 42), total: 22 }));
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        await settle();

        click('Load more');
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'performance',
          cursor: 'p1',
        });
        await settle();
        expect(view.titles()).toHaveLength(22);
        expect(loadMore()).toBeNull();

        fireEvent.click(option('All, 23 issues'));
        expect(view.titles()).toEqual(issues(1, 20).map((row) => row.title));
        callTool.mockResolvedValueOnce(
          page({ rows: issues(21, 23), total: 23 })
        );
        click('Load more');
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'all',
          cursor: 'c1',
        });
      });

      it('sends no second request for a category whose first page is on its way', async () => {
        opened();
        const answer = deferred();
        callTool.mockReturnValueOnce(answer.promise);
        const view = renderView();

        fireEvent.click(option('Performance, 7 issues'));
        fireEvent.click(option('All, 23 issues'));
        fireEvent.click(option('Performance, 7 issues'));
        expect(callTool).toHaveBeenCalledTimes(1);
        expect(view.titles()).toEqual([]);
        // A category's first load is not a refresh: no spinner on Refresh.
        expect(
          screen
            .getByRole('button', { name: 'Refresh' })
            .querySelector('[data-state="spinning"]')
        ).toBeNull();

        await act(async () =>
          answer.resolve(page({ rows: perf(21, 27), total: 7 }))
        );
        expect(view.titles()).toEqual(perf(21, 27).map((row) => row.title));
      });

      it('files a late answer in its own list, and leaves the list shown alone', async () => {
        opened();
        const answer = deferred();
        callTool.mockReturnValueOnce(answer.promise);
        const view = renderView();
        fireEvent.click(view.checkbox('Issue 2'));

        fireEvent.click(option('Performance, 7 issues'));
        fireEvent.click(option('All, 23 issues'));
        await act(async () =>
          answer.resolve(page({ rows: perf(21, 27), total: 7 }))
        );
        expect(pressed()).toEqual(['All, 23 issues']);
        expect(view.titles()).toEqual(issues(1, 20).map((row) => row.title));
        expect(view.checkbox('Issue 2').checked).toBe(true);
        expect(loadMore()).not.toBeNull();

        fireEvent.click(option('Performance, 7 issues'));
        expect(view.titles()).toEqual(perf(21, 27).map((row) => row.title));
        expect(callTool).toHaveBeenCalledTimes(1);
      });

      it('files a late failure in its own list', async () => {
        opened();
        const answer = deferred();
        callTool.mockReturnValueOnce(
          answer.promise.then(() => {
            throw new Error('Forbidden');
          })
        );
        const view = renderView();

        fireEvent.click(option('Performance, 7 issues'));
        fireEvent.click(option('All, 23 issues'));
        await act(async () => answer.resolve(undefined));
        expect(view.titles()).toHaveLength(20);
        expect(inView().queryByText('Forbidden')).toBeNull();

        fireEvent.click(option('Performance, 7 issues'));
        expect(inView().getByText('Forbidden')).not.toBeNull();
        expect(callTool).toHaveBeenCalledTimes(1);
      });

      it('clears every list and the counts on Refresh, and reloads the list shown', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(option('All, 23 issues'));

        const answer = deferred();
        callTool.mockReturnValueOnce(answer.promise);
        click('Refresh');
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'all',
        });
        expect(
          screen
            .getByRole('button', { name: 'Refresh' })
            .querySelector('[data-state="spinning"]')
        ).not.toBeNull();
        // No counts until the reloaded page brings them: placeholders.
        expect(options()).toEqual(['All', 'Security', 'Performance', 'Health']);
        expect(
          group()!.querySelectorAll('[data-slot="count"][data-state="loading"]')
        ).toHaveLength(4);

        await act(async () =>
          answer.resolve(
            page({
              rows: issues(1, 2),
              total: 2,
              counts: { all: 3, security: 2, performance: 1, health: 0 },
            })
          )
        );
        expect(options()).toEqual([
          'All, 3 issues',
          'Security, 2 issues',
          'Performance, 1 issue',
          'Health, 0 issues',
        ]);
        expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);

        // Performance was dropped: it loads again.
        callTool.mockResolvedValueOnce(page({ rows: perf(30, 30), total: 1 }));
        fireEvent.click(option('Performance, 1 issue'));
        expect(callTool).toHaveBeenCalledTimes(3);
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'performance',
        });
        await settle();
        expect(view.titles()).toEqual(['Perf 30']);
      });

      it('ignores an answer to a request made before the refresh', async () => {
        opened();
        const stale = deferred();
        callTool.mockReturnValueOnce(stale.promise);
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        fireEvent.click(option('All, 23 issues'));

        const fresh = { all: 2, security: 2, performance: 0, health: 0 };
        callTool.mockResolvedValueOnce(
          page({ rows: issues(1, 2), total: 2, counts: fresh })
        );
        click('Refresh');
        await settle();
        await act(async () =>
          stale.resolve(
            page({
              rows: perf(21, 27),
              total: 7,
              counts: { all: 99, security: 90, performance: 7, health: 2 },
            })
          )
        );
        expect(options()).toEqual([
          'All, 2 issues',
          'Security, 2 issues',
          'Performance, 0 issues',
          'Health, 0 issues',
        ]);

        // Performance asks again, and shows only the new answer.
        const again = deferred();
        callTool.mockReturnValueOnce(again.promise);
        fireEvent.click(option('Performance, 0 issues'));
        expect(callTool).toHaveBeenCalledTimes(3);
        expect(view.titles()).toEqual([]);
        await act(async () => again.resolve(page({ rows: [], total: 0 })));
        expect(inView().getByText('No issues found')).not.toBeNull();
      });

      it('keeps the selection across filters, and the bar counts all of it', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(view.checkbox('Issue 1'));

        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(view.checkbox('Perf 22'));
        expect(
          screen.getByRole('button', { name: 'Review selected (2)' })
        ).not.toBeNull();

        fireEvent.click(option('All, 23 issues'));
        expect(view.checkbox('Issue 1').checked).toBe(true);
        fireEvent.click(option('Performance, 7 issues'));
        expect(view.checkbox('Perf 22').checked).toBe(true);

        // The issue not in the list shown goes with the review all the same.
        click('Review selected (2)');
        await settle();
        const prompt = sendMessage.mock.lastCall![0];
        expect(prompt).toContain('"title":"Issue 1"');
        expect(prompt).toContain('"title":"Perf 22"');
      });

      it('shares the filter shown with the model, with the selection', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        expect(updateModelContext).not.toHaveBeenCalled();

        fireEvent.click(view.checkbox('Issue 1'));
        const selection: Selection = new Map([['security:check_01', issue(1)]]);
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(selection, 'all')
        );

        fireEvent.click(option('Performance, 7 issues'));
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(selection, 'performance')
        );
        await settle();

        click('Clear');
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(new Map(), 'performance')
        );
      });

      it('hides Health where the counts leave it out', () => {
        opened('all', { all: 19, security: 12, performance: 7 });
        renderView();

        expect(options()).toEqual([
          'All, 19 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
        ]);
      });

      it("hides Health, without counts, where the page's checks say it isn't supported", () => {
        delivered(
          page({
            rows: issues(1, 3),
            total: 3,
            checks: [
              { type: 'security', status: 'complete' },
              { type: 'performance', status: 'complete' },
              { type: 'health', status: 'unsupported' },
            ],
          })
        );
        renderView();

        expect(options()).toEqual(['All', 'Security', 'Performance']);
      });

      it("hides Health, before the result, where the tool's input schema leaves it out", () => {
        host.hostContext = {
          ...FILL,
          toolInfo: {
            tool: {
              name: 'show_issues',
              inputSchema: {
                type: 'object',
                properties: {
                  type: { enum: ['all', 'security', 'performance'] },
                },
              },
            },
          },
        };
        renderView();

        expect(options()).toEqual(['All', 'Security', 'Performance']);
      });

      it('keeps a failed category pressable, and shows why its list is empty', async () => {
        opened('all', {
          all: 19,
          security: 12,
          performance: 7,
          health: null,
        });
        callTool.mockResolvedValueOnce(
          page({
            rows: [],
            total: 0,
            checks: [
              {
                type: 'health',
                status: 'unavailable',
                reason: 'Service temporarily unavailable',
              },
            ],
          })
        );
        renderView();

        const health = option('Health, could not be read');
        expect(health.disabled).toBe(false);
        expect(
          health.querySelector('[data-slot="count"][data-state="failed"]')
        ).not.toBeNull();
        fireEvent.click(health);
        await settle();
        expect(
          inView().getByText(
            'Health checks could not be read: Service temporarily unavailable'
          )
        ).not.toBeNull();
        expect(
          inView().getByText(
            'No issues found in the checks that could be read.'
          )
        ).not.toBeNull();
      });

      it('shows the counts from the opening result, whichever categories were opened', async () => {
        opened('security');
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        renderView();

        expect(options()).toEqual([
          'All, 23 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
          'Health, 4 issues',
        ]);
        // A page without counts leaves them as they were.
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        expect(options()).toEqual([
          'All, 23 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
          'Health, 4 issues',
        ]);
      });

      it('scrolls the list pane to the top on another filter and on Refresh', async () => {
        opened();
        callTool.mockResolvedValue(page({ rows: perf(21, 27), total: 7 }));
        renderView();

        pane().scrollTop = 300;
        fireEvent.click(option('Performance, 7 issues'));
        expect(pane().scrollTop).toBe(0);
        await settle();

        pane().scrollTop = 300;
        click('Refresh');
        expect(pane().scrollTop).toBe(0);
        await settle();
      });

      it('goes back to the opened filter in fit, and stays there back in fill', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(view.checkbox('Issue 1'));
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(view.checkbox('Perf 21'));

        view.hostContextChanged(FIT);
        expect(group()).toBeNull();
        expect(view.range()).toBe('1–5 of 23');
        expect(view.titles()).toEqual([
          'Issue 1',
          'Issue 2',
          'Issue 3',
          'Issue 4',
          'Issue 5',
        ]);
        // The model no longer hears the Performance filter.
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(
            new Map([
              ['security:check_01', issue(1)],
              ['performance:check_21', perf(21, 21)[0]!],
            ])
          )
        );
        fireEvent.click(view.checkbox('Issue 2'));
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(
            new Map([
              ['security:check_01', issue(1)],
              ['performance:check_21', perf(21, 21)[0]!],
              ['security:check_02', issue(2)],
            ])
          )
        );

        view.hostContextChanged(FILL);
        expect(pressed()).toEqual(['All, 23 issues']);
        expect(view.checkbox('Issue 1').checked).toBe(true);
        // Nothing reloaded, and the user changed filter only once.
        expect(callTool).toHaveBeenCalledTimes(1);
        expect(
          host.tracked
            .filter(({ event }) => event === 'mcp_app_filter_changed')
            .map(({ properties }) => properties)
        ).toEqual([{ type: 'performance', cached: false }]);
      });

      it('drops in fit the selected issues not of the opened type', async () => {
        opened('security');
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(view.checkbox('Issue 1'));
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(view.checkbox('Perf 21'));

        view.hostContextChanged(FIT);
        expect(view.checkbox('Issue 1').checked).toBe(true);
        expect(
          screen.getByRole('button', { name: 'Review selected (1)' })
        ).not.toBeNull();
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(new Map([['security:check_01', issue(1)]]))
        );

        view.hostContextChanged(FILL);
        fireEvent.click(option('Performance, 7 issues'));
        expect(view.checkbox('Perf 21').checked).toBe(false);
      });

      it('drops them in fit even when fill was back on the opened type', async () => {
        opened('security');
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(view.checkbox('Perf 21'));
        fireEvent.click(option('Security, 12 issues'));
        fireEvent.click(view.checkbox('Issue 2'));
        expect(
          screen.getByRole('button', { name: 'Review selected (2)' })
        ).not.toBeNull();

        view.hostContextChanged(FIT);
        expect(
          screen.getByRole('button', { name: 'Review selected (1)' })
        ).not.toBeNull();
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(new Map([['security:check_02', issue(2)]]))
        );
      });

      it('names the opened type in the fit heading, and not in fill', () => {
        host.hostContext = FIT;
        opened('security');
        const view = renderView();
        expect(
          screen.getByRole('region', { name: 'Security issues' })
        ).not.toBeNull();

        view.hostContextChanged(FILL);
        expect(screen.getByRole('region', { name: 'Issues' })).not.toBeNull();
      });

      it('says "Issues" in the fit heading for every category', () => {
        host.hostContext = FIT;
        opened('all');
        renderView();
        expect(screen.getByRole('region', { name: 'Issues' })).not.toBeNull();
      });

      it('names the tool input type in the fit heading until the opening result is in', () => {
        host.hostContext = FIT;
        host.input = { project_id: PROJECT, type: 'health' };
        renderView();
        expect(
          screen.getByRole('region', { name: 'Health issues' })
        ).not.toBeNull();
      });

      it('loads the opened filter again in fit, after a refresh in fill dropped it', async () => {
        opened();
        callTool
          .mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }))
          .mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        click('Refresh');
        await settle();

        callTool.mockResolvedValueOnce(
          page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
        );
        view.hostContextChanged(FIT);
        expect(callTool).toHaveBeenCalledTimes(3);
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'all',
        });
        await settle();
        expect(view.range()).toBe('1–5 of 23');
        expect(view.titles()).toEqual([
          'Issue 1',
          'Issue 2',
          'Issue 3',
          'Issue 4',
          'Issue 5',
        ]);
      });
    });

    describe('focus when Load more goes', () => {
      it('moves to the first appended row at the end of the list', async () => {
        manyIssues();
        callTool.mockResolvedValueOnce(
          page({ rows: issues(21, 23), total: 23 })
        );
        const view = renderView();

        loadMore()!.focus();
        click('Load more');
        await settle();
        expect(loadMore()).toBeNull();
        expect(document.activeElement).toBe(view.checkbox('Issue 21'));
      });

      it('moves to Refresh when the server rejects the cursor', async () => {
        manyIssues();
        callTool.mockRejectedValueOnce(
          new ToolCallError('The cursor is invalid.', INVALID_CURSOR_CODE)
        );
        renderView();

        loadMore()!.focus();
        click('Load more');
        await settle();
        expect(document.activeElement).toBe(
          screen.getByRole('button', { name: 'Refresh' })
        );
      });

      it('stays where the user put it', async () => {
        manyIssues();
        callTool.mockResolvedValueOnce(
          page({ rows: issues(21, 23), total: 23 })
        );
        const view = renderView();

        loadMore()!.focus();
        click('Load more');
        view.checkbox('Issue 3').focus();
        await settle();
        expect(document.activeElement).toBe(view.checkbox('Issue 3'));
      });
    });
  });

  describe('issue detail', () => {
    const FILL = {
      displayMode: 'fullscreen',
      availableDisplayModes: ['inline', 'fullscreen'],
      containerDimensions: { width: 960, height: 700 },
    };
    const FIT = {
      displayMode: 'inline',
      availableDisplayModes: ['inline', 'fullscreen'],
      containerDimensions: { width: 600, maxHeight: 800 },
    };
    const DOCS_URL =
      'https://supabase.com/docs/guides/database/database-linter?lint=0013_rls_disabled_in_public';

    /** An object the issue affects: names the user's own things. */
    const object = (n: number) => ({
      id: `object_${n}`,
      resource: {
        type: 'table',
        name: `customer_secrets_${n}`,
        schema: 'private_vault',
      },
      detail: `Table private_vault.customer_secrets_${n} is exposed`,
      severity: 'critical',
    });
    /** `app_get_issue`'s answer for row `n`, with `objects` of `count`. */
    const full = (n: number, objects = 3, count = objects) => ({
      ...issue(n),
      description: `Description ${n}`,
      source: 'lint',
      docs_url: DOCS_URL,
      affected_count: count,
      affected: Array.from({ length: objects }, (_, i) => object(i + 1)),
    });

    const details = (title: string) =>
      screen.getByRole<HTMLButtonElement>('button', {
        name: `Details for ${title}`,
      });
    const detail = () => document.querySelector<HTMLElement>('.issue-detail');
    const heading = () => within(detail()!).getByRole('heading', { level: 3 });
    const listPane = () =>
      document.querySelector<HTMLElement>('[data-slot="list-pane"]')!;
    const getIssueCalls = () =>
      callTool.mock.calls.filter(([name]) => name === 'app_get_issue');
    const objectNames = () =>
      [...detail()!.querySelectorAll('[data-slot="object-name"]')].map(
        (name) => name.textContent
      );

    /** The next `app_get_issue` call waits for `answer`. */
    function deferIssue() {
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

    beforeEach(() => {
      host.displayModes = ['fullscreen', 'inline'];
      host.hostContext = FILL;
      delivered(page({ rows: issues(1, 5), total: 5 }));
    });

    it('toggles the checkbox from the row body, and opens nothing', () => {
      const view = renderView();
      const row = view.checkbox('Issue 2').closest('.issue-row')!;

      fireEvent.click(row.querySelector('[data-slot="title"]')!);
      expect(view.checkbox('Issue 2').checked).toBe(true);
      expect(detail()).toBeNull();
      expect(getIssueCalls()).toHaveLength(0);
    });

    it('opens the detail from the details button, a sibling of the row body, without toggling', async () => {
      callTool.mockResolvedValueOnce(full(2));
      const view = renderView();
      const segment = details('Issue 2');

      fireEvent.click(segment);
      expect(view.checkbox('Issue 2').checked).toBe(false);
      expect(callTool).toHaveBeenCalledWith('app_get_issue', {
        project_id: PROJECT,
        id: 'check_02',
        category: 'security',
      });
      expect(heading().textContent).toBe('Issue 2');
      expect(document.activeElement).toBe(heading());
      expect(segment.getAttribute('aria-current')).toBe('true');
      expect(details('Issue 1').hasAttribute('aria-current')).toBe(false);
      await settle();
      expect(within(detail()!).getByText('Description 2')).not.toBeNull();
    });

    it('has no details button in fit layout', () => {
      host.hostContext = FIT;
      const view = renderView();
      expect(screen.queryByRole('button', { name: /^Details for/ })).toBeNull();
    });

    it('shows a skeleton while the issue loads, then its content in order', async () => {
      host.openLink = vi.fn();
      const read = deferIssue();
      renderView();

      fireEvent.click(details('Issue 1'));
      // The row's title, severity and category show at once.
      expect(heading().textContent).toBe('Issue 1');
      expect(
        detail()!.querySelector('[data-slot="meta"]')!.textContent
      ).toContain('Security · Error · 3 findings');
      expect(detail()!.getAttribute('aria-busy')).toBe('true');
      expect(detail()!.querySelector('[data-slot="skeleton-body"]')).not.toBe(
        null
      );

      await read.answer(full(1));
      expect(detail()!.hasAttribute('aria-busy')).toBe(false);
      expect(detail()!.querySelector('[data-slot="skeleton-body"]')).toBe(null);
      const first = detail()!.querySelector('[data-slot="object"]')!;
      expect(
        first.querySelector('[data-slot="object-type"]')!.textContent
      ).toBe('table');
      expect(objectNames()[0]).toBe('private_vault.customer_secrets_1');
      expect(
        first.querySelector('[data-slot="object-detail"]')!.textContent
      ).toBe('Table private_vault.customer_secrets_1 is exposed');
    });

    it('shows the first 10 objects, then the rest of the 20 on Show more, then "and N more"', async () => {
      callTool.mockResolvedValueOnce(full(1, 20, 25));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(objectNames()).toHaveLength(10);
      expect(within(detail()!).queryByText('and 5 more')).toBeNull();
      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Show 10 more' })
      );
      expect(objectNames()).toHaveLength(20);
      expect(
        within(detail()!).queryByRole('button', { name: /^Show/ })
      ).toBeNull();
      // Focus moves to the first object Show more unfolded.
      expect(document.activeElement).toBe(
        detail()!.querySelectorAll('[data-slot="object"]')[10]
      );
      expect(within(detail()!).getByText('and 5 more')).not.toBeNull();
    });

    it('says "and N more" at once when every object sent is shown', async () => {
      callTool.mockResolvedValueOnce(full(1, 4, 9));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(objectNames()).toHaveLength(4);
      expect(within(detail()!).getByText('and 5 more')).not.toBeNull();
    });

    it('opens the docs link through the host', async () => {
      const openLink = vi.fn<(url: string) => void>();
      host.openLink = openLink;
      callTool.mockResolvedValueOnce(full(1));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      const link = within(detail()!).getByRole('link', {
        name: 'Read the docs',
      });
      expect(link.getAttribute('href')).toBe(DOCS_URL);
      fireEvent.click(link);
      expect(openLink).toHaveBeenCalledWith(DOCS_URL);
    });

    it('offers the docs link to copy on a host that cannot open links', async () => {
      callTool.mockResolvedValueOnce(full(1));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(within(detail()!).queryByRole('link')).toBeNull();
      expect(
        within(detail()!).getByRole('button', { name: 'Copy Docs link' })
      ).not.toBeNull();
    });

    it('goes Back to the list, focus on the details button and the list where it was', async () => {
      callTool.mockResolvedValueOnce(full(3));
      renderView();
      const pane = listPane();
      pane.scrollTop = 300;

      fireEvent.click(details('Issue 3'));
      await settle();
      // The list pane stays in place under the detail, rows and all.
      expect(listPane()).toBe(pane);

      click('Back to issues');
      expect(detail()).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Back to issues' })
      ).toBeNull();
      expect(listPane()).toBe(pane);
      expect(pane.scrollTop).toBe(300);
      expect(document.activeElement).toBe(details('Issue 3'));
    });

    it('shows a failed load inline with Retry, and the list stays usable', async () => {
      callTool.mockRejectedValueOnce(new Error('The connection was lost.'));
      const view = renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(
        within(detail()!).getByText(
          "Details couldn't be loaded. Try again, or ask the assistant about this issue."
        )
      ).not.toBeNull();
      fireEvent.click(view.checkbox('Issue 4'));
      expect(view.checkbox('Issue 4').checked).toBe(true);
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();

      callTool.mockResolvedValueOnce(full(1));
      fireEvent.click(within(detail()!).getByRole('button', { name: 'Retry' }));
      expect(getIssueCalls()).toHaveLength(2);
      await settle();
      expect(within(detail()!).getByText('Description 1')).not.toBeNull();
    });

    it('says the issue may have been fixed when the server no longer reports it', async () => {
      callTool.mockRejectedValueOnce(
        new ToolCallError(
          'The project has no issue "check_01".',
          'issue_not_found'
        )
      );
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(within(detail()!).getByText(ISSUE_GONE_MESSAGE)).not.toBeNull();
      // Asking again can't help: Refresh, in the header, is the way on.
      expect(
        within(detail()!).queryByRole('button', { name: 'Retry' })
      ).toBeNull();
    });

    it('reads each issue once, until a refresh', async () => {
      callTool.mockResolvedValueOnce(full(1));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();
      click('Back to issues');
      fireEvent.click(details('Issue 1'));
      expect(getIssueCalls()).toHaveLength(1);
      expect(within(detail()!).getByText('Description 1')).not.toBeNull();

      // Refresh closes the detail and forgets what was read.
      callTool.mockResolvedValueOnce(page({ rows: issues(1, 5), total: 5 }));
      click('Refresh');
      expect(detail()).toBeNull();
      await settle();
      callTool.mockResolvedValueOnce(full(1));
      fireEvent.click(details('Issue 1'));
      expect(getIssueCalls()).toHaveLength(2);
    });

    it('shows the issue open, not a late answer for another', async () => {
      const first = deferIssue();
      const second = deferIssue();
      renderView();

      fireEvent.click(details('Issue 1'));
      fireEvent.click(details('Issue 2'));
      expect(heading().textContent).toBe('Issue 2');
      await first.answer(full(1));
      expect(heading().textContent).toBe('Issue 2');
      expect(within(detail()!).queryByText('Description 1')).toBeNull();
      expect(detail()!.getAttribute('aria-busy')).toBe('true');

      await second.answer(full(2));
      expect(within(detail()!).getByText('Description 2')).not.toBeNull();
      // Issue 1's answer was kept: opening it again asks for nothing.
      fireEvent.click(details('Issue 1'));
      expect(within(detail()!).getByText('Description 1')).not.toBeNull();
      expect(getIssueCalls()).toHaveLength(2);
    });

    it('drops an answer that arrives after a refresh', async () => {
      const read = deferIssue();
      renderView();
      fireEvent.click(details('Issue 1'));

      callTool.mockResolvedValueOnce(page({ rows: issues(1, 5), total: 5 }));
      click('Refresh');
      await settle();
      await read.answer(full(1));
      expect(detail()).toBeNull();

      // Opened again, it is read again: the stale answer was not kept.
      callTool.mockReturnValueOnce(new Promise(() => {}));
      fireEvent.click(details('Issue 1'));
      expect(getIssueCalls()).toHaveLength(2);
      expect(detail()!.getAttribute('aria-busy')).toBe('true');
    });

    it('stays open across a filter change', async () => {
      delivered(
        page({
          rows: issues(1, 5),
          total: 5,
          counts: { all: 5, security: 5, performance: 0, health: 0 },
        })
      );
      callTool.mockResolvedValueOnce(full(1));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      callTool.mockResolvedValueOnce(page({ rows: [], total: 0 }));
      fireEvent.click(screen.getByRole('button', { name: /^Performance/ }));
      await settle();
      expect(heading().textContent).toBe('Issue 1');
    });

    it('closes when the view returns to fit layout, and stays closed back in fill', async () => {
      callTool.mockResolvedValueOnce(full(1));
      const view = renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      view.hostContextChanged(FIT);
      expect(detail()).toBeNull();
      view.hostContextChanged(FILL);
      expect(detail()).toBeNull();
      expect(getIssueCalls()).toHaveLength(1);
    });

    it("draws fit's first frame with the opened list and no detail", async () => {
      callTool
        .mockResolvedValueOnce(full(1))
        .mockResolvedValueOnce(page({ rows: [], total: 0 }));
      const frames: {
        layout: string | null;
        detail: boolean;
        titles: string[];
      }[] = [];
      const view = renderView({
        onCommit: () =>
          frames.push({
            layout: document
              .querySelector('section')!
              .getAttribute('data-layout'),
            detail: detail() !== null,
            titles: [
              ...document.querySelectorAll('.issue-row [data-slot="title"]'),
            ].map((title) => String(title.textContent)),
          }),
      });
      fireEvent.click(details('Issue 1'));
      await settle();
      fireEvent.click(screen.getByRole('button', { name: /^Performance/ }));
      await settle();
      expect(heading().textContent).toBe('Issue 1');

      frames.length = 0;
      view.hostContextChanged(FIT);
      expect(frames).toEqual([
        {
          layout: null,
          detail: false,
          titles: ['Issue 1', 'Issue 2', 'Issue 3', 'Issue 4', 'Issue 5'],
        },
      ]);
    });

    it('adds to and removes from the selection, in step with the row and the selection bar', async () => {
      callTool.mockResolvedValueOnce(full(2));
      const view = renderView();
      fireEvent.click(details('Issue 2'));
      await settle();
      const actions = within(detail()!);

      fireEvent.click(
        actions.getByRole('button', { name: 'Add to selection' })
      );
      expect(view.checkbox('Issue 2').checked).toBe(true);
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();

      fireEvent.click(view.checkbox('Issue 2'));
      expect(
        actions.getByRole('button', { name: 'Add to selection' })
      ).not.toBeNull();
      fireEvent.click(
        actions.getByRole('button', { name: 'Add to selection' })
      );
      fireEvent.click(
        actions.getByRole('button', { name: 'Remove from selection' })
      );
      expect(view.checkbox('Issue 2').checked).toBe(false);
      expect(
        screen.getByRole('button', { name: 'Review selected' })
      ).not.toBeNull();
    });

    it('sends the follow-up prompt for this issue alone on Review this issue, keeping the selection', async () => {
      callTool.mockResolvedValueOnce(full(2));
      const view = renderView();
      fireEvent.click(view.checkbox('Issue 4'));
      fireEvent.click(details('Issue 2'));
      await settle();

      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Review this issue' })
      );
      await settle();
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        reviewIssuesPrompt({ project: { id: PROJECT } }, [issue(2)])
      );
      expect(within(detail()!).getByText('Handed to chat')).not.toBeNull();
      // The selection bar's own result line is for its own review only.
      expect(
        within(view.section().querySelector('footer')!).queryByText(
          'Handed to chat'
        )
      ).toBeNull();
      expect(view.checkbox('Issue 4').checked).toBe(true);
    });

    it('shares no affected object with the model, and tracks none', async () => {
      callTool.mockResolvedValueOnce(full(2, 20, 25));
      const view = renderView();
      fireEvent.click(details('Issue 2'));
      await settle();
      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Show 10 more' })
      );
      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Add to selection' })
      );
      fireEvent.click(view.checkbox('Issue 3'));
      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Review this issue' })
      );
      await settle();

      expect(updateModelContext).toHaveBeenCalled();
      const shared = JSON.stringify([
        updateModelContext.mock.calls,
        sendMessage.mock.calls,
        host.tracked,
      ]);
      for (const text of ['customer_secrets', 'private_vault', 'Description']) {
        expect(shared).not.toContain(text);
      }
    });
  });

  describe('telemetry', () => {
    const tracked = (event: string) =>
      host.tracked
        .filter((entry) => entry.event === event)
        .map((entry) => entry.properties);

    it('tracks a sent review with the count and de-duplicated lint names', async () => {
      delivered(
        page({
          rows: [
            issue(1),
            issue(1, { category: 'performance', title: 'Issue 1 perf' }),
            issue(2),
          ],
          total: 3,
        })
      );
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      fireEvent.click(view.checkbox('Issue 1 perf'));
      fireEvent.click(view.checkbox('Issue 2'));
      click('Review selected (3)');
      await settle();

      expect(tracked('mcp_app_followup_sent')).toEqual([
        {
          action: 'review_selected',
          outcome: 'sent',
          selected_count: 3,
          lint_names: ['check_01', 'check_02'],
        },
      ]);
    });

    it.each([
      ['refused', new Error('The assistant did not accept the message.')],
      ['invalid', new MessageTooLongError()],
      ['invalid', new EmptyMessageError()],
    ])('tracks a %s review', async (outcome, error) => {
      manyIssues();
      sendMessage.mockRejectedValue(error);
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Review selected (1)');
      await settle();

      expect(tracked('mcp_app_followup_sent')).toEqual([
        {
          action: 'review_selected',
          outcome,
          selected_count: 1,
          lint_names: ['check_01'],
        },
      ]);
    });

    it('tracks no review where the host takes no messages', () => {
      host.sendMessage = undefined;
      manyIssues();
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      expect(tracked('mcp_app_followup_sent')).toEqual([]);
    });

    it('tracks the Refresh button as a user refresh once it settles', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      renderView();

      click('Refresh');
      // A second press while the first page loads starts nothing.
      click('Refresh');
      expect(tracked('mcp_app_view_refreshed')).toEqual([]);
      await settle();

      expect(tracked('mcp_app_view_refreshed')).toEqual([
        { trigger: 'user', outcome: 'success' },
      ]);
    });

    it('tracks a failed refresh as an error', async () => {
      manyIssues();
      callTool.mockRejectedValue(new Error('Forbidden'));
      renderView();

      click('Refresh');
      await settle();

      expect(tracked('mcp_app_view_refreshed')).toEqual([
        { trigger: 'user', outcome: 'error' },
      ]);
    });

    it('tracks refresh_issues_view as an agent refresh', async () => {
      manyIssues();
      callTool.mockResolvedValue(page({ rows: issues(1, 21), total: 21 }));
      renderView();

      await callViewTool();
      await settle();

      expect(tracked('mcp_app_view_refreshed')).toEqual([
        { trigger: 'agent', outcome: 'success' },
      ]);
    });

    it.each([
      ['user', async () => click('Refresh')],
      ['agent', async () => void (await callViewTool())],
    ])(
      'tracks an error for a refresh by the %s when no check could be read',
      async (trigger, refresh) => {
        manyIssues();
        callTool.mockResolvedValue(
          page({
            rows: [],
            total: 0,
            checks: [
              { type: 'security', status: 'unavailable', reason: 'Down' },
              { type: 'performance', status: 'unsupported' },
              { type: 'health', status: 'unavailable', reason: 'Down' },
            ],
          })
        );
        renderView();

        await refresh();
        await settle();

        expect(tracked('mcp_app_view_refreshed')).toEqual([
          { trigger, outcome: 'error' },
        ]);
      }
    );

    it('tracks a refresh as a success when some checks could be read', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({
          rows: issues(1, 2),
          total: 2,
          checks: [
            { type: 'security', status: 'complete' },
            { type: 'health', status: 'unavailable', reason: 'Down' },
          ],
        })
      );
      renderView();

      click('Refresh');
      await settle();

      expect(tracked('mcp_app_view_refreshed')).toEqual([
        { trigger: 'user', outcome: 'success' },
      ]);
    });

    it('tracks a refresh under the view instance it started in', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      renderView();

      click('Refresh');
      // A newer tool result arrives while the refresh is in flight.
      host.viewInstanceId = 'inst-2';
      await settle();

      expect(
        host.tracked
          .filter((entry) => entry.event === 'mcp_app_view_refreshed')
          .map((entry) => entry.viewInstanceId)
      ).toEqual(['inst-1']);
    });

    it('tracks a review under the view instance it was sent from', async () => {
      manyIssues();
      let resolveSend: () => void = () => {};
      sendMessage.mockReturnValue(
        new Promise<void>((resolve) => (resolveSend = resolve))
      );
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Review selected (1)');
      // A newer tool result arrives while the message is being sent.
      host.viewInstanceId = 'inst-2';
      resolveSend();
      await settle();

      expect(
        host.tracked
          .filter((entry) => entry.event === 'mcp_app_followup_sent')
          .map((entry) => entry.viewInstanceId)
      ).toEqual(['inst-1']);
    });

    it('tracks nothing for paging, even to a new server page', async () => {
      manyIssues();
      callTool.mockResolvedValue(page({ rows: issues(21, 23), total: 23 }));
      renderView();

      for (let i = 0; i < 4; i++) click('Next page');
      await settle();
      click('Previous page');

      expect(callTool).toHaveBeenCalledTimes(1);
      expect(host.tracked).toEqual([]);
    });

    it('tracks selecting and deselecting an issue, but not Clear', () => {
      delivered(
        page({
          rows: [
            issue(1, {
              category: 'performance',
              severity: 'warning',
              affected_count: 7,
            }),
            issue(2),
          ],
          total: 2,
        })
      );
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      fireEvent.click(view.checkbox('Issue 2'));
      fireEvent.click(view.checkbox('Issue 1'));
      click('Clear');

      expect(tracked('mcp_app_issue_selected')).toEqual([
        {
          lint_name: 'check_01',
          category: 'performance',
          severity: 'warning',
          affected_count: 7,
          selected_count: 1,
          selected: true,
        },
        {
          lint_name: 'check_02',
          category: 'security',
          severity: 'critical',
          affected_count: 3,
          selected_count: 2,
          selected: true,
        },
        {
          lint_name: 'check_01',
          category: 'performance',
          severity: 'warning',
          affected_count: 7,
          selected_count: 1,
          selected: false,
        },
      ]);
      expect(host.tracked.map((entry) => entry.event)).toEqual([
        'mcp_app_issue_selected',
        'mcp_app_issue_selected',
        'mcp_app_issue_selected',
      ]);
    });

    it('tracks no toggle while a review is sent', () => {
      manyIssues();
      sendMessage.mockReturnValue(new Promise<void>(() => {}));
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Review selected (1)');
      fireEvent.click(view.checkbox('Issue 2'));

      expect(tracked('mcp_app_issue_selected')).toHaveLength(1);
    });

    describe('display mode', () => {
      it('sends the display mode on a selection, a review and a refresh, as it is at each', async () => {
        manyIssues();
        callTool.mockResolvedValue(
          page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
        );
        host.hostContext = { displayMode: 'inline' };
        const view = renderView();

        fireEvent.click(view.checkbox('Issue 1'));
        click('Refresh');
        await settle();
        // The host shows the view in fullscreen now.
        view.hostContextChanged({ displayMode: 'fullscreen' });
        fireEvent.click(view.checkbox('Issue 2'));
        click('Review selected (2)');
        await settle();

        expect(
          host.tracked.map(({ event, properties }) => [
            event,
            (properties as { display_mode?: string }).display_mode,
          ])
        ).toEqual([
          ['mcp_app_issue_selected', 'inline'],
          ['mcp_app_view_refreshed', 'inline'],
          ['mcp_app_issue_selected', 'fullscreen'],
          ['mcp_app_followup_sent', 'fullscreen'],
        ]);
      });

      it('sends the mode a review and a refresh started in, not the one they settle in', async () => {
        manyIssues();
        let resolveSend: () => void = () => {};
        sendMessage.mockReturnValue(
          new Promise<void>((resolve) => (resolveSend = resolve))
        );
        let answerRefresh: (value: unknown) => void = () => {};
        callTool.mockReturnValue(
          new Promise((resolve) => (answerRefresh = resolve))
        );
        host.hostContext = { displayMode: 'inline' };
        const view = renderView();

        fireEvent.click(view.checkbox('Issue 1'));
        click('Review selected (1)');
        click('Refresh');
        view.hostContextChanged({ displayMode: 'fullscreen' });
        resolveSend();
        answerRefresh(
          page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
        );
        await settle();

        expect(tracked('mcp_app_followup_sent')).toEqual([
          expect.objectContaining({ display_mode: 'inline' }),
        ]);
        expect(tracked('mcp_app_view_refreshed')).toEqual([
          expect.objectContaining({ display_mode: 'inline' }),
        ]);
      });
    });

    describe('fill layout', () => {
      const FILL = {
        displayMode: 'fullscreen',
        availableDisplayModes: ['inline', 'fullscreen'],
        containerDimensions: { width: 960, height: 700 },
      };
      const filter = (name: RegExp) =>
        fireEvent.click(
          within(
            screen.getByRole('group', { name: 'Filter issues by category' })
          ).getByRole('button', { name })
        );
      const details = (title: string) =>
        fireEvent.click(
          screen.getByRole('button', { name: `Details for ${title}` })
        );
      const detail = () => document.querySelector<HTMLElement>('.issue-detail');

      beforeEach(() => {
        host.displayModes = ['fullscreen', 'inline'];
        host.hostContext = FILL;
      });

      it('tracks each filter change, and whether its list was cached', async () => {
        delivered(
          page({
            rows: issues(1, 5),
            total: 5,
            counts: { all: 5, security: 5, performance: 2, health: 0 },
          })
        );
        callTool.mockResolvedValueOnce(
          page({
            rows: [issue(6, { category: 'performance' })],
            total: 1,
          })
        );
        renderView();

        filter(/^Performance/);
        await settle();
        filter(/^All/);
        filter(/^Performance/);

        expect(tracked('mcp_app_filter_changed')).toEqual([
          { type: 'performance', cached: false },
          { type: 'all', cached: true },
          { type: 'performance', cached: true },
        ]);
        expect(callTool).toHaveBeenCalledTimes(1);
      });

      it('tracks each detail opened, read or cached, with the issue fields only', async () => {
        delivered(
          page({
            rows: [
              issue(1, { id: 'rls_disabled_in_public' }),
              issue(2, {
                id: 'custom_check_private.secret_table',
                category: 'performance',
                severity: 'warning',
              }),
            ],
            total: 2,
          })
        );
        callTool.mockImplementation(async (_name, args) => ({
          ...issue(args.id === 'rls_disabled_in_public' ? 1 : 2),
          id: args.id,
          category: args.category,
          description: 'Table private.secret_table is exposed',
          source: 'lint',
          affected: [],
        }));
        renderView();

        details('Issue 1');
        await settle();
        click('Back to issues');
        details('Issue 2');
        await settle();
        click('Back to issues');
        // Read already: opened again from the cache, and still tracked.
        details('Issue 1');

        expect(tracked('mcp_app_issue_detail_opened')).toEqual([
          {
            lint_name: 'rls_disabled_in_public',
            category: 'security',
            severity: 'critical',
          },
          {
            // The view redacts it when it sends (see `telemetry.ts`).
            lint_name: 'custom_check_private.secret_table',
            category: 'performance',
            severity: 'warning',
          },
          {
            lint_name: 'rls_disabled_in_public',
            category: 'security',
            severity: 'critical',
          },
        ]);
        expect(
          callTool.mock.calls.filter(([name]) => name === 'app_get_issue')
        ).toHaveLength(2);
      });

      it('tracks a review from the detail as one selected issue, and one from the selection bar by its selection', async () => {
        delivered(page({ rows: issues(1, 5), total: 5 }));
        callTool.mockResolvedValueOnce({
          ...issue(2),
          description: 'Description 2',
          source: 'lint',
          affected: [],
        });
        const view = renderView();

        details('Issue 2');
        await settle();
        fireEvent.click(
          within(detail()!).getByRole('button', { name: 'Review this issue' })
        );
        await settle();
        fireEvent.click(view.checkbox('Issue 4'));
        fireEvent.click(view.checkbox('Issue 5'));
        click('Review selected (2)');
        await settle();

        expect(tracked('mcp_app_followup_sent')).toEqual([
          {
            action: 'review_selected',
            outcome: 'sent',
            selected_count: 1,
            lint_names: ['check_02'],
            display_mode: 'fullscreen',
          },
          {
            action: 'review_selected',
            outcome: 'sent',
            selected_count: 2,
            lint_names: ['check_04', 'check_05'],
            display_mode: 'fullscreen',
          },
        ]);
      });

      it('tracks a review from the detail that the host refuses', async () => {
        delivered(page({ rows: issues(1, 5), total: 5 }));
        callTool.mockResolvedValueOnce({
          ...issue(2),
          description: 'Description 2',
          source: 'lint',
          affected: [],
        });
        sendMessage.mockRejectedValue(new Error('Refused.'));
        renderView();

        details('Issue 2');
        await settle();
        fireEvent.click(
          within(detail()!).getByRole('button', { name: 'Review this issue' })
        );
        await settle();

        expect(tracked('mcp_app_followup_sent')).toEqual([
          expect.objectContaining({
            action: 'review_selected',
            outcome: 'refused',
          }),
        ]);
      });
    });
  });
});
