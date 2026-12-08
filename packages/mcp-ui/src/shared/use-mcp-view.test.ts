import type {
  App,
  McpUiHostCapabilities,
} from '@modelcontextprotocol/ext-apps';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { readViewData, VIEW_DATA_META_KEY } from './tool-result';
import type { McpViewOptions, McpViewTool } from './use-mcp-view';
import { useMcpView } from './use-mcp-view';

type ToolResult = Parameters<NonNullable<App['ontoolresult']>>[0];

/** A view's own event, for the tests of `events`. */
const testPicked = z.object({ kind: z.enum(['a']) });

const sdk = vi.hoisted(() => ({
  capabilities: {} as McpUiHostCapabilities,
  /** What happened to the fake app, in order. */
  log: [] as string[],
  app: undefined as unknown as App,
  /** Every app created, in order. */
  apps: [] as App[],
  /** The capabilities the view declared to the host. */
  declared: undefined as unknown,
  /** The `autoResize` the view gave `useApp`. */
  autoResize: undefined as boolean | undefined,
  /** Size reports started (`on`) and stopped (`off`) on the app, in order. */
  sizeReports: [] as ('on' | 'off')[],
  hostContext: undefined as unknown,
  /** Runs right after `onAppCreated`, before the app is in state. */
  afterCreate: undefined as ((app: App) => void) | undefined,
  /** How the host answers `requestDisplayMode`: by default, as asked. */
  answerDisplayMode: undefined as
    | ((params: { mode: string }) => Promise<{ mode: string }>)
    | undefined,
}));

// Creates the fake app, calls `onAppCreated`, then "connects" on the next
// effect, as the SDK's `useApp` does.
vi.mock('@modelcontextprotocol/ext-apps/react', async () => {
  const { useEffect, useState } = await import('react');
  return {
    useHostStyles: () => {},
    useApp: ({
      capabilities,
      autoResize,
      onAppCreated,
    }: {
      capabilities?: unknown;
      autoResize?: boolean;
      onAppCreated?: (app: App) => void;
    }) => {
      sdk.declared = capabilities;
      sdk.autoResize = autoResize;
      const [app, setApp] = useState<App | null>(null);
      useEffect(() => {
        const created = {
          registerTool: vi.fn((name: string) => {
            sdk.log.push(`registered ${name}`);
            return { disable: vi.fn() };
          }),
          getHostCapabilities: () => sdk.capabilities,
          getHostContext: () => sdk.hostContext,
          getHostVersion: () => ({ name: 'ChatGPT', version: '9.9' }),
          openLink: vi.fn().mockResolvedValue({}),
          sendMessage: vi.fn().mockResolvedValue({}),
          updateModelContext: vi.fn().mockResolvedValue({}),
          callServerTool: vi.fn().mockResolvedValue({
            content: [{ type: 'text', text: '{"ok":true}' }],
          }),
          requestDisplayMode: vi.fn(
            async (params: { mode: string }) =>
              (await sdk.answerDisplayMode?.(params)) ?? { mode: params.mode }
          ),
          setupSizeChangedNotifications: vi.fn(() => {
            sdk.sizeReports.push('on');
            return () => sdk.sizeReports.push('off');
          }),
        } as unknown as App;
        sdk.app = created;
        sdk.apps.push(created);
        onAppCreated?.(created);
        sdk.afterCreate?.(created);
        sdk.log.push('connected');
        setApp(created);
      }, []);
      return { app, isConnected: Boolean(app), error: null };
    },
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sdk.hostContext = undefined;
  sdk.afterCreate = undefined;
  sdk.answerDisplayMode = undefined;
  sdk.capabilities = {};
  sdk.log = [];
  sdk.apps = [];
  sdk.sizeReports = [];
});

function view(
  capabilities: McpUiHostCapabilities = {},
  options: Omit<McpViewOptions<unknown>, 'view'> = {}
) {
  sdk.capabilities = capabilities;
  return renderHook(() =>
    useMcpView<unknown>('test-view', { view: 'issues', ...options })
  );
}

const deliver = (result: ToolResult) =>
  act(() => sdk.app.ontoolresult?.(result));

/**
 * A host notification carrying only the changed fields. Like the SDK's `App`,
 * it merges them into a new `getHostContext()` object, then calls the handler.
 */
const hostChanges = (changed: object) =>
  act(() => {
    sdk.hostContext = { ...(sdk.hostContext as object), ...changed };
    sdk.app.onhostcontextchanged?.(changed as never);
  });

/** A view whose one tool, as of each render, is `test_tool` with these props. */
function viewWithTool(initialProps: Omit<McpViewTool, 'name' | 'description'>) {
  const hook = renderHook(
    (props) =>
      useMcpView<unknown>('test-view', {
        view: 'issues',
        tools: () => [
          { name: 'test_tool', description: 'The test tool.', ...props },
        ],
      }),
    { initialProps }
  );
  const registerTool = vi.mocked(sdk.app.registerTool);
  return {
    ...hook,
    registerTool,
    /** The model calls the tool, through the app. */
    call: () => (registerTool.mock.calls[0]![2] as () => Promise<unknown>)(),
    /** The app registration's `disable`. */
    disable: () => registerTool.mock.results[0]!.value.disable,
  };
}

const text = (value: string) => async () => value;

describe('useMcpView', () => {
  it('declares itself inline-only to the host', () => {
    const { result } = view();
    expect(sdk.declared).toEqual({ availableDisplayModes: ['inline'] });
    expect(result.current.displayModes).toEqual(['inline']);
  });

  describe('with a display modes marker in its HTML', () => {
    afterEach(() => {
      document.head
        .querySelectorAll('meta[name="supabase-display-modes"]')
        .forEach((meta) => meta.remove());
    });

    function marked(content: string) {
      const meta = document.createElement('meta');
      meta.name = 'supabase-display-modes';
      meta.content = content;
      document.head.append(meta);
    }

    it.each([
      ['inline', ['inline']],
      ['fullscreen inline', ['fullscreen', 'inline']],
      ['fullscreen', ['fullscreen', 'inline']],
      // Claude fails `ui/initialize` on an unknown mode: never declare one.
      ['fullscreen sidebar pip', ['fullscreen', 'inline']],
      ['sidebar', ['inline']],
      ['', ['inline']],
    ])('"%s" declares %j', (content, declared) => {
      marked(content);
      const { result } = view();
      expect(sdk.declared).toEqual({ availableDisplayModes: declared });
      expect(result.current.displayModes).toEqual(declared);
    });
  });

  it('registers its tools once, before connecting', () => {
    const tools = () =>
      ['first_tool', 'second_tool'].map((name) => ({
        name,
        description: `The ${name}.`,
        handler: text('Done.'),
      }));
    const { rerender } = view({}, { tools });
    rerender();
    expect(sdk.log).toEqual([
      'registered first_tool',
      'registered second_tool',
      'connected',
    ]);
    expect(sdk.app.registerTool).toHaveBeenCalledWith(
      'first_tool',
      { description: 'The first_tool.' },
      expect.any(Function)
    );
  });

  it("calls the latest render's handler", async () => {
    const { rerender, call, registerTool } = viewWithTool({
      handler: text('First.'),
    });
    await expect(call()).resolves.toEqual({
      content: [{ type: 'text', text: 'First.' }],
    });

    rerender({ handler: text('Second.') });
    await expect(call()).resolves.toEqual({
      content: [{ type: 'text', text: 'Second.' }],
    });
    rerender({
      handler: async () => {
        throw new Error('Cannot.');
      },
    });
    await expect(call()).resolves.toEqual({
      content: [{ type: 'text', text: 'Cannot.' }],
      isError: true,
    });
    expect(registerTool).toHaveBeenCalledTimes(1);
  });

  it('disables a tool once a render says so, for good', () => {
    const { rerender, disable } = viewWithTool({ handler: text('Done.') });
    expect(disable()).not.toHaveBeenCalled();

    rerender({ handler: text('Done.'), disabled: true });
    expect(disable()).toHaveBeenCalledTimes(1);

    rerender({ handler: text('Done.'), disabled: true });
    rerender({ handler: text('Done.'), disabled: false });
    expect(disable()).toHaveBeenCalledTimes(1);
  });

  it('disables it on each app, as <StrictMode> creates two in development', () => {
    const { rerender } = renderHook(
      ({ disabled }) =>
        useMcpView<unknown>('test-view', {
          view: 'issues',
          tools: () => [
            {
              name: 'test_tool',
              description: 'The test tool.',
              handler: text('Done.'),
              disabled,
            },
          ],
        }),
      { initialProps: { disabled: false }, reactStrictMode: true }
    );
    const handles = sdk.apps.map(
      (app) => vi.mocked(app.registerTool).mock.results[0]!.value
    );
    expect(handles).toHaveLength(2);

    rerender({ disabled: true });
    for (const handle of handles)
      expect(handle.disable).toHaveBeenCalledTimes(1);
  });

  it('registers no tools for a view that declares none', () => {
    view();
    expect(sdk.app.registerTool).not.toHaveBeenCalled();
    expect(sdk.log).toEqual(['connected']);
  });

  it('reads the JSON text by default', () => {
    const { result } = view();
    deliver({ content: [{ type: 'text', text: '{"id":"abc"}' }] });
    expect(result.current.toolCall).toEqual({
      status: 'ready',
      data: { id: 'abc' },
    });
  });

  it('ignores _meta view data by default', () => {
    const { result } = view();
    deliver({
      content: [{ type: 'text', text: '{"id":"abc"}' }],
      _meta: { [VIEW_DATA_META_KEY]: { page: 1 } },
    });
    expect(result.current.toolCall).toEqual({
      status: 'ready',
      data: { id: 'abc' },
    });
  });

  it('uses the reader it is given', () => {
    const { result } = view({}, { read: readViewData });
    deliver({
      content: [{ type: 'text', text: 'Opened the issues view.' }],
      _meta: { [VIEW_DATA_META_KEY]: { page: 1 } },
    });
    expect(result.current.toolCall).toEqual({
      status: 'ready',
      data: { page: 1 },
    });
  });

  it('does not parse prose as JSON when a view-data result has no _meta', () => {
    const { result } = view({}, { read: readViewData });
    deliver({
      content: [{ type: 'text', text: 'Opened the issues view for the user.' }],
    });
    expect(result.current.toolCall).toEqual({
      status: 'ready',
      data: undefined,
    });
  });

  it('turns an error from the reader into the error state', () => {
    const { result } = view(
      {},
      {
        read: () => {
          throw new Error('Unreadable.');
        },
      }
    );
    deliver({ content: [{ type: 'text', text: 'x' }] });
    expect(result.current.toolCall).toEqual({
      status: 'error',
      message: 'Error: Unreadable.',
    });
  });

  it('offers no host actions the host lacks', () => {
    const { result } = view({});
    expect(result.current.app).not.toBeNull();
    expect(result.current.sendMessage).toBeUndefined();
    expect(result.current.updateModelContext).toBeUndefined();
    expect(result.current.callTool).toBeUndefined();
    expect(result.current.openLink).toBeUndefined();
  });

  it('sends messages through the message limits when the host takes them', async () => {
    const { result } = view({ message: { text: {} } });
    await result.current.sendMessage?.('Review\n\n\n\n\nthese');
    expect(sdk.app.sendMessage).toHaveBeenCalledWith({
      role: 'user',
      content: [{ type: 'text', text: 'Review\n\n\nthese' }],
    });
    await expect(
      result.current.sendMessage?.('a'.repeat(8001))
    ).rejects.toThrow(/8,000/);
  });

  it('updates the model context when the host accepts it', async () => {
    const { result } = view({ updateModelContext: { text: {} } });
    const params = { content: [{ type: 'text' as const, text: 'Selected' }] };
    await expect(result.current.updateModelContext?.(params)).resolves.toBe(
      undefined
    );
    expect(sdk.app.updateModelContext).toHaveBeenCalledWith(params);
  });

  it('updates and clears viewInstanceId across host tool results', () => {
    const { result, rerender } = view();
    expect(result.current.viewInstanceId).toBeUndefined();

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 'inst-123' },
    });
    expect(result.current.viewInstanceId).toBe('inst-123');

    rerender();
    expect(result.current.viewInstanceId).toBe('inst-123');

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 'inst-456' },
    });
    expect(result.current.viewInstanceId).toBe('inst-456');

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
    });
    expect(result.current.viewInstanceId).toBeUndefined();

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 'inst-789' },
    });
    expect(result.current.viewInstanceId).toBe('inst-789');

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 42 },
    });
    expect(result.current.viewInstanceId).toBeUndefined();
  });

  it('attaches viewInstanceId to callTool request _meta when present', async () => {
    const { result } = view({ serverTools: {} });

    await result.current.callTool?.('app_paginate_issues', { type: 'all' });
    expect(sdk.app.callServerTool).toHaveBeenLastCalledWith({
      name: 'app_paginate_issues',
      arguments: { type: 'all' },
    });

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 'inst-123' },
    });
    await result.current.callTool?.('app_paginate_issues', { type: 'all' });
    expect(sdk.app.callServerTool).toHaveBeenLastCalledWith({
      name: 'app_paginate_issues',
      arguments: { type: 'all' },
      _meta: { 'supabase.com/viewInstanceId': 'inst-123' },
    });

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
    });
    await result.current.callTool?.('app_paginate_issues', { type: 'all' });
    expect(sdk.app.callServerTool).toHaveBeenLastCalledWith({
      name: 'app_paginate_issues',
      arguments: { type: 'all' },
    });
  });

  describe('onHostContextChange', () => {
    /**
     * A view that keeps the display mode its listener last heard, and logs
     * each render's `hostContext` mode beside it.
     */
    function listening() {
      const renders: [unknown, unknown][] = [];
      const hook = renderHook(() => {
        const view = useMcpView<unknown>('test-view', { view: 'issues' });
        const [heard, setHeard] = useState<unknown>();
        const { onHostContextChange } = view;
        useEffect(
          () =>
            onHostContextChange((hostContext) =>
              setHeard(hostContext.displayMode)
            ),
          [onHostContextChange]
        );
        renders.push([view.hostContext?.displayMode, heard]);
        return view;
      });
      return { ...hook, renders };
    }

    it('tells a listener each change, merged into the context', () => {
      sdk.hostContext = { theme: 'light', displayMode: 'inline' };
      const { result } = view();
      const listener = vi.fn();
      result.current.onHostContextChange(listener);

      hostChanges({ displayMode: 'fullscreen' });
      expect(listener).toHaveBeenCalledOnce();
      expect(listener).toHaveBeenLastCalledWith({
        theme: 'light',
        displayMode: 'fullscreen',
      });
      expect(result.current.hostContext).toEqual({
        theme: 'light',
        displayMode: 'fullscreen',
      });
    });

    it('tells a listener the context read on connect, and renders what it sets with the new context', () => {
      sdk.hostContext = { displayMode: 'inline' };
      const { renders } = listening();
      expect(renders.at(-1)).toEqual(['inline', 'inline']);

      renders.length = 0;
      hostChanges({ displayMode: 'fullscreen' });
      expect(renders).toEqual([['fullscreen', 'fullscreen']]);
    });

    it('stops telling a listener once it stops, and stays the same function', () => {
      const { result, rerender } = view();
      const { onHostContextChange } = result.current;
      const listener = vi.fn();
      const stop = onHostContextChange(listener);
      hostChanges({ theme: 'dark' });
      stop();
      hostChanges({ theme: 'light' });

      expect(listener).toHaveBeenCalledOnce();
      expect(listener).toHaveBeenCalledWith({ theme: 'dark' });
      rerender();
      expect(result.current.onHostContextChange).toBe(onHostContextChange);
    });
  });

  describe('size reports', () => {
    const FIT = { containerDimensions: { width: 600, maxHeight: 800 } };
    const FILL = {
      displayMode: 'fullscreen',
      containerDimensions: { width: 600, height: 700 },
    };

    it('reports the size itself, never through the SDK on connect', () => {
      view();
      expect(sdk.autoResize).toBe(false);
      expect(sdk.sizeReports).toEqual(['on']);
    });

    it('stops in a fixed-height container and starts again once the view fits', () => {
      sdk.hostContext = FIT;
      view();
      expect(sdk.sizeReports).toEqual(['on']);

      hostChanges(FILL);
      expect(sdk.sizeReports).toEqual(['on', 'off']);
      // Other host context changes in fill don't start them.
      hostChanges({ theme: 'dark' });
      expect(sdk.sizeReports).toEqual(['on', 'off']);

      hostChanges(FIT);
      expect(sdk.sizeReports).toEqual(['on', 'off', 'on']);
    });

    it('never reports when the view opens in a fixed-height container', () => {
      sdk.hostContext = FILL;
      view();
      expect(sdk.sizeReports).toEqual([]);
    });

    it('reports in fullscreen until the host has measured the height', () => {
      sdk.hostContext = {
        displayMode: 'fullscreen',
        containerDimensions: { width: 600 },
      };
      view();
      expect(sdk.sizeReports).toEqual(['on']);
    });
  });

  describe('telemetry', () => {
    const CONFIG = {
      posthogHost: 'https://eu.i.posthog.com',
      posthogKey: 'phc_key',
    };

    /** A result opening view instance `id`, with telemetry unless `config` is null. */
    const opened = (id?: string, config: unknown = CONFIG): ToolResult => ({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: {
        ...(id && { 'supabase.com/viewInstanceId': id }),
        ...(config !== null && { 'supabase.com/telemetry': config }),
      },
    });

    function stubFetch() {
      const fetch = vi.fn().mockResolvedValue(new Response());
      vi.stubGlobal('fetch', fetch);
      return fetch;
    }

    /** Each sent event's body. */
    const bodies = (fetch: ReturnType<typeof vi.fn>) =>
      fetch.mock.calls.map(
        ([, init]) =>
          JSON.parse((init as RequestInit).body as string) as {
            event: string;
            distinct_id: string;
            properties: Record<string, unknown>;
          }
      );

    it('sends nothing without the telemetry config', () => {
      const fetch = stubFetch();
      const { result } = view({ openLinks: {} });
      deliver(opened('inst-1', null));
      result.current.track('mcp_app_link_requested', { destination: 'docs' });
      result.current.openLink?.('https://supabase.com/docs');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('sends nothing without a view instance ID', () => {
      const fetch = stubFetch();
      const { result } = view();
      deliver(opened(undefined));
      result.current.track('mcp_app_link_requested', { destination: 'docs' });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('sends nothing for an error result', () => {
      const fetch = stubFetch();
      view();
      deliver({ ...opened('inst-1'), isError: true });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('tracks the mount once per view instance, under <StrictMode> and across renders', () => {
      const fetch = stubFetch();
      sdk.hostContext = { displayMode: 'inline' };
      const { result, rerender } = renderHook(
        () => useMcpView<unknown>('test-view', { view: 'create_branch' }),
        { reactStrictMode: true }
      );
      const track = result.current.track;

      deliver(opened('inst-1'));
      rerender();
      deliver(opened('inst-1'));
      rerender();
      expect(bodies(fetch)).toEqual([
        expect.objectContaining({
          event: 'mcp_app_view_mounted',
          distinct_id: 'inst-1',
          properties: expect.objectContaining({
            display_mode: 'inline',
            view: 'create_branch',
            view_instance_id: 'inst-1',
            host: 'chatgpt',
            host_name: 'ChatGPT',
            host_version: '9.9',
          }),
        }),
      ]);

      deliver(opened('inst-2'));
      expect(bodies(fetch).map((body) => body.distinct_id)).toEqual([
        'inst-1',
        'inst-2',
      ]);
      expect(result.current.track).toBe(track);
    });

    it('tracks the display mode when the result comes before the host context', () => {
      const fetch = stubFetch();
      sdk.hostContext = { displayMode: 'inline' };
      // The result is in state in the same render as the app, before the
      // host context is.
      sdk.afterCreate = (app) => app.ontoolresult?.(opened('inst-1'));
      view();

      expect(bodies(fetch)).toEqual([
        expect.objectContaining({
          event: 'mcp_app_view_mounted',
          properties: expect.objectContaining({ display_mode: 'inline' }),
        }),
      ]);
    });

    it('sends the PostHog config from the latest result', () => {
      const fetch = stubFetch();
      view();
      deliver(
        opened('inst-1', { ...CONFIG, posthogHost: 'https://a.example/' })
      );
      deliver(
        opened('inst-2', { ...CONFIG, posthogHost: 'https://b.example' })
      );
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        'https://a.example/i/v0/e/',
        'https://b.example/i/v0/e/',
      ]);
    });

    it('keeps a snapshot track on its view instance after a newer result', () => {
      const fetch = stubFetch();
      const { result } = view();
      deliver(opened('inst-1'));
      const snapshotTrack = result.current.snapshotTrack;
      const snapshot = snapshotTrack();

      deliver(opened('inst-2'));
      expect(result.current.snapshotTrack).toBe(snapshotTrack);
      fetch.mockClear();
      snapshot('mcp_app_link_requested', { destination: 'docs' });
      result.current.track('mcp_app_link_requested', { destination: 'docs' });

      expect(bodies(fetch).map((body) => body.distinct_id)).toEqual([
        'inst-1',
        'inst-2',
      ]);
    });

    it("sends the view's own events, checked against their schemas", () => {
      const fetch = stubFetch();
      const { result } = renderHook(() =>
        useMcpView<unknown, { test_picked: typeof testPicked }>('test-view', {
          view: 'issues',
          events: { test_picked: testPicked },
        })
      );
      deliver(opened('inst-1'));
      fetch.mockClear();

      result.current.track('test_picked', { kind: 'a', note: 'free text' } as {
        kind: 'a';
      });
      result.current.track('test_picked', { kind: 'b' as 'a' });
      result.current.track('mcp_app_link_requested', { destination: 'docs' });
      // @ts-expect-error Not a value of the event's schema.
      result.current.track('test_picked', { kind: 'c' });

      expect(
        bodies(fetch).map(({ event, properties: { kind, destination } }) => ({
          event,
          kind,
          destination,
        }))
      ).toEqual([
        { event: 'test_picked', kind: 'a' },
        { event: 'test_picked' },
        { event: 'mcp_app_link_requested', destination: 'docs' },
        { event: 'test_picked' },
      ]);
      expect(bodies(fetch)[0]!.properties).not.toHaveProperty('note');
    });

    it("sends no other view's events", () => {
      const fetch = stubFetch();
      const { result } = renderHook(() =>
        useMcpView<unknown>('test-view', { view: 'create_branch' })
      );
      deliver(opened('inst-1'));
      fetch.mockClear();

      // @ts-expect-error The issues view's event, which this view lacks.
      result.current.track('mcp_app_filter_changed', {
        type: 'all',
        cached: false,
      });
      // @ts-expect-error Likewise, through a snapshot.
      result.current.snapshotTrack()('mcp_app_issue_selected', {});
      expect(fetch).not.toHaveBeenCalled();
    });

    it('tracks where a requested link goes, never the link', () => {
      const fetch = stubFetch();
      const { result } = view({ openLinks: {} });
      deliver({
        ...opened('inst-1'),
        _meta: {
          ...opened('inst-1')._meta,
          'supabase.com/dashboardUrl': 'https://supabase.green/dashboard',
        },
      });
      fetch.mockClear();

      for (const url of [
        'https://supabase.green/dashboard/project/abcdefghijklmnopqrst',
        'https://supabase.com/docs/guides/database/postgres/row-level-security',
        'https://example.com/elsewhere',
      ]) {
        result.current.openLink?.(url);
      }

      expect(sdk.app.openLink).toHaveBeenCalledTimes(3);
      const sent = bodies(fetch);
      expect(sent.map((body) => body.event)).toEqual([
        'mcp_app_link_requested',
        'mcp_app_link_requested',
        'mcp_app_link_requested',
      ]);
      expect(sent.map((body) => body.properties.destination)).toEqual([
        'studio',
        'docs',
        'other',
      ]);
      expect(JSON.stringify(sent)).not.toMatch(
        /abcdefghij|row-level|example\.com/
      );
    });

    describe('display mode', () => {
      const INLINE = {
        displayMode: 'inline',
        availableDisplayModes: ['inline', 'fullscreen'],
      };
      /** The events after the mount, with their own properties. */
      const events = (fetch: ReturnType<typeof vi.fn>) =>
        bodies(fetch)
          .filter((body) => body.event !== 'mcp_app_view_mounted')
          .map(({ event, properties }) => {
            const { from, to, source } = properties;
            return { event, from, to, source };
          });
      const expand = (result: { current: { requestDisplayMode?: unknown } }) =>
        act(async () => {
          await (
            result.current.requestDisplayMode as (
              mode: string
            ) => Promise<string>
          )('fullscreen');
        });

      it('tracks a change the host makes, such as on load, as the host', () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        view();
        deliver(opened('inst-1'));

        // Claude opens its side panel after the result (`preferredDisplayMode`).
        hostChanges({ displayMode: 'fullscreen' });
        hostChanges({ theme: 'dark' });
        hostChanges({ displayMode: 'inline' });
        expect(events(fetch)).toEqual([
          {
            event: 'mcp_app_display_mode_changed',
            from: 'inline',
            to: 'fullscreen',
            source: 'host',
          },
          {
            event: 'mcp_app_display_mode_changed',
            from: 'fullscreen',
            to: 'inline',
            source: 'host',
          },
        ]);
      });

      it('tracks no change for a view the host opens in fullscreen: the mount has the mode', () => {
        const fetch = stubFetch();
        sdk.hostContext = { ...INLINE, displayMode: 'fullscreen' };
        view();
        deliver(opened('inst-1'));
        hostChanges({ containerDimensions: { width: 600, height: 700 } });

        expect(bodies(fetch)).toEqual([
          expect.objectContaining({
            event: 'mcp_app_view_mounted',
            properties: expect.objectContaining({
              display_mode: 'fullscreen',
            }),
          }),
        ]);
      });

      it('tracks an expand once, by the button, when the host reports the mode after answering', async () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        const { result } = view();
        deliver(opened('inst-1'));

        await expand(result);
        hostChanges({ displayMode: 'fullscreen' });
        expect(sdk.app.requestDisplayMode).toHaveBeenCalledWith({
          mode: 'fullscreen',
        });
        expect(events(fetch)).toEqual([
          {
            event: 'mcp_app_display_mode_changed',
            from: 'inline',
            to: 'fullscreen',
            source: 'expand_button',
          },
        ]);
        expect(result.current.currentDisplayMode()).toBe('fullscreen');
      });

      it('tracks a declined expand, and no change', async () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        sdk.answerDisplayMode = async () => ({ mode: 'inline' });
        const { result } = view();
        deliver(opened('inst-1'));

        await expand(result);
        const sent = bodies(fetch).filter(
          (body) => body.event !== 'mcp_app_view_mounted'
        );
        expect(sent.map((body) => body.event)).toEqual([
          'mcp_app_display_mode_declined',
        ]);
      });

      it('tracks nothing when the request fails', async () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        sdk.answerDisplayMode = async () => {
          throw new Error('Not supported');
        };
        const { result } = view();
        deliver(opened('inst-1'));

        await expect(
          act(() => result.current.requestDisplayMode!('fullscreen'))
        ).rejects.toThrow('Not supported');
        expect(events(fetch)).toEqual([]);
      });

      it('sends the display mode on a link request, as of the latest change', async () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        const { result } = view({ openLinks: {} });
        deliver(opened('inst-1'));

        result.current.openLink?.('https://supabase.com/docs');
        // The host answers the expand, and has not reported it yet.
        await expand(result);
        result.current.openLink?.('https://supabase.com/docs');
        hostChanges({ displayMode: 'fullscreen' });
        hostChanges({ displayMode: 'inline' });
        result.current.openLink?.('https://supabase.com/docs');

        expect(
          bodies(fetch)
            .filter((body) => body.event === 'mcp_app_link_requested')
            .map((body) => body.properties.display_mode)
        ).toEqual(['inline', 'fullscreen', 'inline']);
      });
    });

    it('keeps the view working when sending fails', () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          throw new Error('Blocked by CSP');
        })
      );
      const { result } = view({ openLinks: {} });
      deliver(opened('inst-1'));
      expect(result.current.toolCall).toEqual({
        status: 'ready',
        data: { ok: true },
      });
      expect(() =>
        result.current.openLink?.('https://supabase.com/docs')
      ).not.toThrow();
      expect(sdk.app.openLink).toHaveBeenCalledTimes(1);
    });
  });
});
