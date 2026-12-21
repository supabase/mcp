import type { ToolCallState } from '../../shared/use-mcp-view';
import type { McpViewTool } from '../../shared/use-view-tools';

/** What the mocked `useMcpView` reads from, and records into. */
export const host = {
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
  /** The app as far as the display mode uses it; `null` can't expand. */
  app: null as {
    requestDisplayMode: (params: {
      mode: string;
    }) => Promise<{ mode: string }>;
  } | null,
  hostContext: undefined as Record<string, unknown> | undefined,
  /** Who hears each host context change (`hostcontextchanged`). */
  hostContextListeners: new Set<(hostContext: unknown) => void>(),
  /** The connected app, as far as the view uses it directly. */
  connection: {
    getHostContext: () => host.hostContext,
    addEventListener: (
      _event: 'hostcontextchanged',
      listener: (hostContext: unknown) => void
    ) => {
      host.hostContextListeners.add(listener);
    },
    removeEventListener: (
      _event: 'hostcontextchanged',
      listener: (hostContext: unknown) => void
    ) => {
      host.hostContextListeners.delete(listener);
    },
  },
  /** The display modes the view declared, from its HTML's marker. */
  displayModes: ['inline'] as string[],
};

/**
 * The module the view's tests mock `../../shared/use-mcp-view` with. A test file
 * registers it with
 * `vi.mock('../../shared/use-mcp-view', async () => (await import('./test-host')).mockUseMcpView())`:
 * `vi.mock` is hoisted per test file, so it can't live in a shared helper.
 */
// As the real hook: the view's tools are registered, then the app connects.
// Calls go to the latest render's tools, and a disabled tool stays disabled.
export async function mockUseMcpView() {
  const { useEffect, useState } = await import('react');
  const { useViewDisplayMode } = await import('../../shared/use-display-mode');
  const { viewEvents } = await import('../../shared/telemetry');
  const { issuesEvents } = await import('../../shared/telemetry-constants');
  const events: Record<string, { shape: object }> = viewEvents(issuesEvents);
  // As the real `track`: an event that declares `display_mode` gets the
  // host context's.
  const withMode = (
    event: string,
    properties: unknown,
    mode = host.hostContext?.displayMode
  ) =>
    events[event] && 'display_mode' in events[event].shape
      ? { display_mode: mode, ...(properties as object) }
      : properties;
  // Tracks no display mode change: the real hook's tests cover it.
  const quietTelemetry = () => {
    const state = {};
    return {
      trackGeneral: () => {},
      snapshotTrackGeneral: () => () => {},
      current: () => state,
      update: (next: object) => Object.assign(state, next),
    };
  };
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
      const [telemetry] = useState(quietTelemetry);
      const display = useViewDisplayMode({
        app: host.app as never,
        hostContext: host.hostContext,
        declared: host.displayModes as never,
        telemetry,
      });
      return {
        toolCall: host.toolCall,
        app: host.connection,
        input: host.input,
        hostContext: host.hostContext,
        display,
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
            properties: withMode(event, properties),
            viewInstanceId: host.viewInstanceId,
          });
        },
        snapshotTrack: () => {
          const viewInstanceId = host.viewInstanceId;
          const mode = host.hostContext?.displayMode;
          return (event: string, properties: unknown) => {
            host.tracked.push({
              event,
              properties: withMode(event, properties, mode),
              viewInstanceId,
            });
          };
        },
      };
    },
  };
}
