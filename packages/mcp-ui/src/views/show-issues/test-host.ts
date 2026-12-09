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
        app: null,
        input: host.input,
        hostContext: undefined,
        hostCapabilities: {},
        dashboardUrl: 'https://supabase.com/dashboard',
        callTool: host.callTool,
        inputText: (key: string) => {
          const value = host.input?.[key];
          return typeof value === 'string' ? value : undefined;
        },
        openLink: undefined,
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
}
