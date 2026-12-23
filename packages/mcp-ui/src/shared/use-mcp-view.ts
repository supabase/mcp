import type { CallToolResult } from '@modelcontextprotocol/client';
import type { App, McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import { useApp } from '@modelcontextprotocol/ext-apps/react';
import {
  DASHBOARD_URL_META_KEY,
  VIEW_INSTANCE_ID_META_KEY,
  VIEW_NAME_META_KEY,
} from '@supabase/mcp-server-supabase/apps-meta-keys';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import { useEffect, useRef, useState } from 'react';
import {
  callTool as callServerTool,
  type CallTool,
  type CallToolForResult,
  callToolForResult as callServerToolForResult,
} from './call-tool';
import { type SendMessage, sendMessage } from './send-message';
import { linkDestination, type Track, type ViewEvents } from './telemetry';
import type { OwnEvents } from './telemetry-constants';
import {
  parseToolResult,
  readTelemetryConfig,
  readToolError,
  readViewInstanceId,
} from './tool-result';
import {
  type DisplayMode,
  declaredDisplayModes,
  useViewDisplayMode,
} from './use-display-mode';
import { useHostStyles } from './use-host-styles';
import { useViewTelemetry } from './use-view-telemetry';
import { type McpViewTool, useViewTools } from './use-view-tools';

export type ToolCallState<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'cancelled'; reason?: string }
  /** The tool call returned an error, or the view couldn't read its result. */
  | { status: 'error'; message: string };

/**
 * Replaces what the host shares with the model about the view
 * (`ui/update-model-context`). Each update replaces the last, so send the
 * whole state each time; `{ content: [] }` clears it.
 */
export type UpdateModelContext = (
  params: Parameters<App['updateModelContext']>[0]
) => Promise<void>;

/** No events of a view's own: it sends the general ones only. */
type NoOwnEvents = Record<never, never>;

export type McpViewOptions<T, Own extends OwnEvents = NoOwnEvents> = {
  /** The view's name in product telemetry, shared with the server's logs. */
  view: McpAppsTelemetry.View;
  /**
   * The view's own product events (see `telemetry.ts`), which `track` sends
   * besides the general ones. Read once, when the view mounts.
   */
  events?: Own;
  /**
   * The tools the model can call. Registered once, before the view connects
   * so the handshake declares them: which tools there are, and their names
   * and descriptions, are read then. Read again after every render, so a call
   * runs the `handler` of the latest render and the latest `disabled`
   * applies. A function, so it can use values the view computes after
   * `useMcpView` returns.
   */
  tools?: () => readonly McpViewTool[];
  /**
   * Reads the view's data from the successful tool result. Defaults to the
   * JSON text (`parseToolResult`). It may throw: the message becomes the
   * `error` state. Read once, when the view mounts, so it need not be
   * stable.
   */
  read?: (result: CallToolResult) => T;
};

export type McpView<T, Own extends OwnEvents = NoOwnEvents> = {
  toolCall: ToolCallState<T>;
  /**
   * The connected app, `null` until the host handshake completes. A view
   * hears each change of the host context with
   * `app.addEventListener('hostcontextchanged', …)`, in the same tick as the
   * update to `hostContext`; the SDK has merged it into `app.getHostContext()`
   * by then.
   */
  app: App | null;
  /** Arguments of the tool call the view was opened for, once received. */
  input: Record<string, unknown> | undefined;
  /** The host context as of the latest read; undefined until the host sends one. */
  hostContext: McpUiHostContext | undefined;
  /**
   * The display mode the view is shown in, the view's way to ask for
   * fullscreen, and its layout (see `useViewDisplayMode`). The view declares
   * fullscreen to the host only when its HTML's marker lists it (see
   * `declaredDisplayModes`).
   */
  display: DisplayMode;
  /** Dashboard base URL the server links to, from the tool result's `_meta`. */
  dashboardUrl: string;
  /**
   * Sends a product event: a general one or one of the view's `events` (see
   * `telemetry.ts`). Stable, and a no-op unless the tool result configured
   * telemetry and carried a view instance ID. An event that declares
   * `display_mode` gets the current one.
   */
  track: Track<ViewEvents<Own>>;
  /**
   * Returns a `track` fixed to the current view instance and display mode,
   * for an event sent after an await: a newer tool result or mode while it
   * waits doesn't change the event. Stable.
   */
  snapshotTrack: () => Track<ViewEvents<Own>>;
  /**
   * Calls a tool on the originating server; undefined until the app is
   * connected, and when the host can't proxy tool calls.
   */
  callTool: CallTool | undefined;
  /**
   * `callTool`, but returns the whole result, for a view whose data is in
   * `_meta`. Defined whenever `callTool` is.
   */
  callToolForResult: CallToolForResult | undefined;
  /** A string argument of the tool call, if sent and a string. */
  inputText: (key: string) => string | undefined;
  /**
   * Asks the host to open a link, and tracks where it goes (never the URL);
   * undefined when the host can't open links (a sandboxed view can't open
   * them itself).
   */
  openLink: ((url: string) => void) | undefined;
  /**
   * Sends a message to the assistant as the user, tidied to fit what
   * Claude accepts; rejects when it is too long or the host refuses it.
   * Undefined when the host can't receive messages from views.
   */
  sendMessage: SendMessage | undefined;
  /**
   * Shares the view's state with the model for its next turn. Undefined when
   * the host doesn't accept context updates.
   */
  updateModelContext: UpdateModelContext | undefined;
};

/**
 * Connects a view to its host. Returns the state of the tool call the view
 * was opened for (its result once it arrives, as the view's `read` option
 * reads it: the JSON text by default), the app, the tool input, the host
 * context, the display mode, and helpers built on them (`callTool`,
 * `inputText`, `openLink`, `sendMessage`, `updateModelContext`, `track`). A
 * helper is undefined when the host can't do what it does. Also registers
 * the view's `tools`, applies the host's styles (see `useHostStyles`),
 * reports the view's size to the host while the view sets its own height or
 * takes the host's cap on it (see `DisplayMode.cappedHeight`) and, where
 * telemetry is configured, tracks the view's mount once per view
 * instance and each change of display mode after it.
 */
export function useMcpView<T, Own extends OwnEvents = NoOwnEvents>(
  name: string,
  options: McpViewOptions<T, Own>
): McpView<T, Own> {
  const [toolCall, setToolCall] = useState<ToolCallState<T>>({
    status: 'loading',
  });
  const [input, setInput] = useState<Record<string, unknown>>();
  const [hostContext, setHostContext] = useState<McpUiHostContext>();
  // Older servers don't send it; they only link to production.
  const [dashboardUrl, setDashboardUrl] = useState(
    'https://supabase.com/dashboard'
  );
  // Read before the app is created: the handshake declares them.
  const [displayModes] = useState(declaredDisplayModes);
  const telemetry = useViewTelemetry<Own>({
    view: options.view,
    events: options.events,
  });
  const { track, trackGeneral, snapshotTrack } = telemetry;
  // Before `useApp`, so its effect registers the tools with what this
  // render disabled.
  const registerTools = useViewTools({ tools: options.tools });
  // The view instance whose mount was tracked: once each, not again for a
  // repeated result or under <StrictMode>.
  const mountedInstance = useRef<string>(undefined);

  const { app, error } = useApp({
    appInfo: { name, version: '0.0.0' },
    capabilities: { availableDisplayModes: [...displayModes] },
    // Size reports are started and stopped below, by layout.
    autoResize: false,
    // Runs before the app connects: every listener and tool set here is in
    // place for the handshake, so no notification after it is missed.
    onAppCreated: (app) => {
      telemetry.update({ app });
      app.addEventListener('toolinput', ({ arguments: args }) =>
        setInput(args)
      );
      app.addEventListener('toolresult', (result) => {
        const metaUrl = result._meta?.[DASHBOARD_URL_META_KEY];
        if (typeof metaUrl === 'string') setDashboardUrl(metaUrl);
        const instanceId = readViewInstanceId(result);
        const config = readTelemetryConfig(result);
        telemetry.update({ viewInstanceId: instanceId, config });
        if (result.isError) {
          setToolCall({
            status: 'error',
            message: readToolError(result).message,
          });
          return;
        }
        let data: T;
        try {
          data = (options.read ?? parseToolResult<T>)(result);
        } catch (err) {
          setToolCall({ status: 'error', message: String(err) });
          return;
        }
        setToolCall({ status: 'ready', data });
        if (config && instanceId && mountedInstance.current !== instanceId) {
          mountedInstance.current = instanceId;
          trackGeneral('mcp_app_view_exposed', {});
        }
      });
      // Without this, a cancelled call (by the user or host) would leave the
      // view loading forever.
      app.addEventListener('toolcancelled', ({ reason }) => {
        setToolCall({ status: 'cancelled', reason });
      });
      // The SDK has merged the notification's fields into `getHostContext()`.
      app.addEventListener('hostcontextchanged', () =>
        setHostContext(app.getHostContext())
      );
      registerTools(app);
    },
  });

  // The host context sent with the handshake.
  useEffect(() => {
    const context = app?.getHostContext();
    if (context) setHostContext(context);
  }, [app]);

  // Until the host context is in state, as the app has it.
  const display = useViewDisplayMode({
    app,
    hostContext: hostContext ?? app?.getHostContext(),
    declared: displayModes,
    telemetry,
  });

  // The view reports the size it sets itself while it fits, and the cap it
  // takes in fill under one; a fixed height it just fills.
  const reportsSize = display.layout === 'fit';
  useEffect(() => {
    if (!app || !reportsSize) return;
    return app.setupSizeChangedNotifications();
  }, [app, reportsSize]);
  const { cappedHeight } = display;
  useEffect(() => {
    if (!app || cappedHeight === undefined) return;
    void app.sendSizeChanged({ height: cappedHeight });
  }, [app, cappedHeight]);

  useHostStyles(app, hostContext);

  const hostCapabilities = app?.getHostCapabilities() ?? {};
  const callMeta = ({ viewInstanceId }: { viewInstanceId?: string }) => ({
    [VIEW_NAME_META_KEY]: options.view,
    ...(viewInstanceId && { [VIEW_INSTANCE_ID_META_KEY]: viewInstanceId }),
  });
  return {
    toolCall: error ? { status: 'error', message: error.message } : toolCall,
    app,
    input,
    hostContext,
    display,
    dashboardUrl,
    track,
    snapshotTrack,
    callTool:
      app && hostCapabilities.serverTools
        ? (name, args) =>
            callServerTool(app, name, args, callMeta(telemetry.current()))
        : undefined,
    callToolForResult:
      app && hostCapabilities.serverTools
        ? (name, args) =>
            callServerToolForResult(
              app,
              name,
              args,
              callMeta(telemetry.current())
            )
        : undefined,
    inputText: (key) => {
      const value = input?.[key];
      return typeof value === 'string' ? value : undefined;
    },
    openLink:
      app && hostCapabilities.openLinks
        ? (url) => {
            // Records the click (intent), not that the host opened the link.
            trackGeneral('mcp_app_link_clicked', {
              destination: linkDestination(url, dashboardUrl),
            });
            void app.openLink({ url });
          }
        : undefined,
    sendMessage:
      app && hostCapabilities.message
        ? (text) => sendMessage(app, text)
        : undefined,
    updateModelContext:
      app && hostCapabilities.updateModelContext
        ? async (params) => {
            await app.updateModelContext(params);
          }
        : undefined,
  };
}
