import type { CallToolResult } from '@modelcontextprotocol/client';
import type {
  App,
  McpUiHostCapabilities,
} from '@modelcontextprotocol/ext-apps';
import { useApp } from '@modelcontextprotocol/ext-apps/react';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import { useEffect, useRef, useState } from 'react';
import { callTool as callServerTool, type CallTool } from './call-tool';
import { type SendMessage, sendMessage } from './send-message';
import {
  linkDestination,
  type OwnEvents,
  type Track,
  type ViewEvents,
} from './telemetry';
import {
  parseToolResult,
  readTelemetryConfig,
  readToolError,
  readViewInstanceId,
  VIEW_INSTANCE_ID_META_KEY,
} from './tool-result';
import {
  declaredDisplayModes,
  layoutOf,
  type ViewDisplayMode,
} from './use-display-mode';
import { type HostContext, useHostContext } from './use-host-context';
import { useHostStyles } from './use-host-styles';
import {
  type TrackedDisplayMode,
  useTrackedDisplayMode,
} from './use-tracked-display-mode';
import { generalOnly, useViewTelemetry } from './use-view-telemetry';
import { type McpViewTool, useViewTools } from './use-view-tools';

export type { McpViewTool } from './use-view-tools';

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
  /** The connected app, `null` until the host handshake completes. */
  app: App | null;
  /** Arguments of the tool call the view was opened for, once received. */
  input: Record<string, unknown> | undefined;
  hostContext: HostContext['hostContext'];
  /**
   * Calls `listener` with each new host context, in the same tick as the
   * update to `hostContext` (see `useHostContext`). Stable.
   */
  onHostContextChange: HostContext['onHostContextChange'];
  /**
   * The display modes the view declared to the host, from its HTML (see
   * `declaredDisplayModes`): `['inline']` unless the server allowed
   * fullscreen.
   */
  displayModes: readonly ViewDisplayMode[];
  /** What the host supports, once connected (empty until then). */
  hostCapabilities: McpUiHostCapabilities;
  /**
   * The display mode the view is shown in, for product events: the host's
   * answer to the last `requestDisplayMode`, or its host context, whichever
   * came last. Undefined until the host says. Stable.
   */
  currentDisplayMode: TrackedDisplayMode['currentDisplayMode'];
  /**
   * Asks the host to show the view in `mode`, and resolves with the mode the
   * host set, which can be unchanged. Only the expand button calls it, so
   * telemetry records a change it makes with `source: 'expand_button'`, and
   * an unchanged answer as `mcp_app_display_mode_declined`. Rejects when the
   * request fails. Undefined until the app is connected.
   */
  requestDisplayMode: TrackedDisplayMode['requestDisplayMode'] | undefined;
  /** Dashboard base URL the server links to, from the tool result's `_meta`. */
  dashboardUrl: string;
  /** Server-minted view instance ID from the tool result's `_meta`. */
  viewInstanceId: string | undefined;
  /**
   * Sends a product event: a general one or one of the view's `events` (see
   * `telemetry.ts`). Stable, and a no-op unless the tool result configured
   * telemetry and carried a view instance ID.
   */
  track: Track<ViewEvents<Own>>;
  /**
   * Returns a `track` fixed to the current view instance, for an event sent
   * after an await: a newer tool result while it waits doesn't take the event
   * over. Stable.
   */
  snapshotTrack: () => Track<ViewEvents<Own>>;
  /**
   * Calls a tool on the originating server; undefined until the app is
   * connected, and when the host can't proxy tool calls.
   */
  callTool: CallTool | undefined;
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
 * reads it: the JSON text by default), the app, the tool input, the host context
 * (and a way to hear each change of it) and capabilities, and helpers built on them (`callTool`, `inputText`,
 * `openLink`, `sendMessage`, `updateModelContext`, `track`). A helper is
 * undefined when the host can't do what it does. Also registers the view's
 * `tools`, applies the host's styles (see `useHostStyles`), reports the
 * view's size to the host while the view sets its own height and, where
 * telemetry is configured, tracks the view's mount once per view instance and
 * each change of display mode after it.
 */
export function useMcpView<T, Own extends OwnEvents = NoOwnEvents>(
  name: string,
  options: McpViewOptions<T, Own>
): McpView<T, Own> {
  const [toolCall, setToolCall] = useState<ToolCallState<T>>({
    status: 'loading',
  });
  const [input, setInput] = useState<Record<string, unknown>>();
  const { hostContext, onHostContextChange, readHostContext } =
    useHostContext();
  // Older servers don't send it; they only link to production.
  const [dashboardUrl, setDashboardUrl] = useState(
    'https://supabase.com/dashboard'
  );
  const [viewInstanceId, setViewInstanceId] = useState<string>();
  // Read before the app is created: the handshake declares them.
  const [displayModes] = useState(declaredDisplayModes);
  const telemetry = useViewTelemetry<Own>({
    view: options.view,
    events: options.events,
  });
  const { track, snapshotTrack } = telemetry;
  // Before `useApp`, so its effect registers the tools with what this
  // render disabled.
  const registerTools = useViewTools({ tools: options.tools });

  const { app, error } = useApp({
    appInfo: { name, version: '0.0.0' },
    capabilities: { availableDisplayModes: [...displayModes] },
    // Size reports are started and stopped below, by layout.
    autoResize: false,
    // Runs before the app connects: every handler and tool set here is in
    // place for the handshake, so no notification after it is missed.
    onAppCreated: (app) => {
      app.ontoolinput = ({ arguments: args }) => setInput(args);
      app.ontoolresult = (result) => {
        // DASHBOARD_URL_META_KEY in mcp-server-supabase `src/apps/index.ts`.
        const metaUrl = result._meta?.['supabase.com/dashboardUrl'];
        if (typeof metaUrl === 'string') setDashboardUrl(metaUrl);
        const instanceId = readViewInstanceId(result);
        telemetry.update({
          viewInstanceId: instanceId,
          config: readTelemetryConfig(result),
        });
        setViewInstanceId(instanceId);
        if (result.isError) {
          setToolCall({
            status: 'error',
            message: readToolError(result).message,
          });
          return;
        }
        try {
          setToolCall({
            status: 'ready',
            data: (options.read ?? parseToolResult<T>)(result),
          });
        } catch (err) {
          setToolCall({ status: 'error', message: String(err) });
        }
      };
      // Without this, a cancelled call (by the user or host) would leave the
      // view loading forever.
      app.ontoolcancelled = ({ reason }) => {
        setToolCall({ status: 'cancelled', reason });
      };
      app.onhostcontextchanged = () => readHostContext(app);
      registerTools(app);
    },
  });

  const updateTelemetry = telemetry.update;
  useEffect(() => {
    updateTelemetry({ app: app ?? undefined });
    // After `app` is set for `track`, so a listener can send an event.
    if (app) readHostContext(app);
  }, [app, updateTelemetry, readHostContext]);

  const reportsSize = layoutOf(hostContext ?? app?.getHostContext()) === 'fit';
  useEffect(() => {
    if (!app || !reportsSize) return;
    return app.setupSizeChangedNotifications();
  }, [app, reportsSize]);

  // Once per view instance: not again on a re-render or under <StrictMode>,
  // but again for a later tool result with a new instance ID.
  const mountedInstance = useRef<string>(undefined);
  const ready = toolCall.status === 'ready';
  const displayMode = hostContext?.displayMode;
  const telemetryNow = telemetry.current;
  useEffect(() => {
    const { config, viewInstanceId: instanceId } = telemetryNow();
    if (!ready || !app || !config || !instanceId) return;
    if (mountedInstance.current === instanceId) return;
    mountedInstance.current = instanceId;
    // The host context may not be in state yet when the result comes first.
    generalOnly(track)('mcp_app_view_mounted', {
      display_mode: displayMode ?? app.getHostContext()?.displayMode,
    });
  }, [ready, app, viewInstanceId, displayMode, track, telemetryNow]);

  // After the mount event, so a change in the same commit is sent after it.
  const { currentDisplayMode, requestDisplayMode } = useTrackedDisplayMode({
    displayMode,
    telemetry,
  });

  useHostStyles(app, hostContext);

  const hostCapabilities = app?.getHostCapabilities() ?? {};
  return {
    toolCall: error ? { status: 'error', message: error.message } : toolCall,
    app,
    input,
    hostContext,
    onHostContextChange,
    displayModes,
    hostCapabilities,
    currentDisplayMode,
    requestDisplayMode: app ? requestDisplayMode : undefined,
    dashboardUrl,
    viewInstanceId,
    track,
    snapshotTrack,
    callTool:
      app && hostCapabilities.serverTools
        ? (name, args) =>
            callServerTool(
              app,
              name,
              args,
              telemetry.current().viewInstanceId
                ? {
                    [VIEW_INSTANCE_ID_META_KEY]:
                      telemetry.current().viewInstanceId,
                  }
                : undefined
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
            generalOnly(track)('mcp_app_link_requested', {
              destination: linkDestination(url, dashboardUrl),
              display_mode: currentDisplayMode(),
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
