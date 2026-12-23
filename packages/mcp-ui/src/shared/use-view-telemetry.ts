import type { App, McpUiDisplayMode } from '@modelcontextprotocol/ext-apps';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import { useCallback, useRef, useState } from 'react';
import { capture, type Track, type ViewEvents, viewEvents } from './telemetry';
import type { GeneralEvents, OwnEvents } from './telemetry-constants';

/**
 * What `track` sends with: the telemetry config and view instance from the
 * tool result, the app from when it is created, and the display mode the
 * view is shown in (see `useViewDisplayMode`).
 */
export type TelemetryState = {
  config?: McpAppsTelemetry.Config;
  viewInstanceId?: string;
  /** For the host's name and version, and its display mode until `displayMode` is known. */
  app?: App;
  /** The display mode as the view last recorded it; undefined until the host says. */
  displayMode?: McpUiDisplayMode;
};

export type ViewTelemetryOptions<Own extends OwnEvents> = {
  /** The view's name in product telemetry, shared with the server's logs. */
  view: McpAppsTelemetry.View;
  /**
   * The view's own product events (see `telemetry.ts`), which `track` sends
   * besides the general ones. Read once, when the view mounts.
   */
  events?: Own;
};

/** The part of a view's telemetry that sends the general events. */
export type GeneralTelemetry = {
  /** `track` for the general events only, which `useMcpView` sends. Stable. */
  trackGeneral: Track<GeneralEvents>;
  /** `snapshotTrack` for the general events only. Stable. */
  snapshotTrackGeneral: () => Track<GeneralEvents>;
  /** What `track` sends with as of now. Stable. */
  current: () => Readonly<TelemetryState>;
  /** Changes what `track` sends with from now on. Stable. */
  update: (state: TelemetryState) => void;
};

export type ViewTelemetry<Own extends OwnEvents> = GeneralTelemetry & {
  /**
   * Sends a product event: a general one or one of the view's `events`.
   * Stable, and a no-op until `update` has given it a config, a view instance
   * ID and the app. An event whose schema declares `display_mode` gets the
   * current one unless its properties carry one.
   */
  track: Track<ViewEvents<Own>>;
  /**
   * Returns a `track` fixed to what it sends with now, the display mode
   * included, for an event sent after an await: a newer tool result or mode
   * while it waits doesn't change the event. Stable.
   */
  snapshotTrack: () => Track<ViewEvents<Own>>;
};

/** The display mode events carry: as recorded, else as the host context has it. */
const displayModeOf = (state: TelemetryState) =>
  state.displayMode ?? state.app?.getHostContext()?.displayMode;

/**
 * Sends a view's product events (see `telemetry.ts`) with what the view
 * learns as it runs, which `update` hands it: the telemetry config and view
 * instance ID from the tool result, the app once created, and the display
 * mode.
 */
export function useViewTelemetry<Own extends OwnEvents>(
  options: ViewTelemetryOptions<Own>
): ViewTelemetry<Own> {
  const [events] = useState(() => viewEvents(options.events));
  // What `track` sends with, as of the latest tool result and connection, so
  // `track` can stay stable.
  const telemetry = useRef<TelemetryState>({});
  const telemetryView = options.view;
  const trackWith = useCallback(
    (state: TelemetryState): Track<ViewEvents<Own>> =>
      (event, properties) => {
        const { config, viewInstanceId, app } = state;
        if (!config || !viewInstanceId || !app) return;
        let host: { name?: string; version?: string } | undefined;
        try {
          host = app.getHostVersion();
        } catch {
          host = undefined;
        }
        // The display mode unless the properties carry one: sent only with
        // an event that declares it (see `capture`).
        capture(
          { events, config, view: telemetryView, viewInstanceId, host },
          event,
          Object.assign({ display_mode: displayModeOf(state) }, properties)
        );
      },
    [events, telemetryView]
  );
  const track = useCallback<Track<ViewEvents<Own>>>(
    (event, properties) => trackWith(telemetry.current)(event, properties),
    [trackWith]
  );
  const snapshotTrack = useCallback(
    () =>
      trackWith({
        ...telemetry.current,
        displayMode: displayModeOf(telemetry.current),
      }),
    [trackWith]
  );
  const current = useCallback(() => telemetry.current, []);
  const update = useCallback((state: TelemetryState) => {
    Object.assign(telemetry.current, state);
  }, []);
  // Sound: a view's own events can't redeclare a general one (see
  // `OwnEvents`).
  return {
    track,
    trackGeneral: track as Track<GeneralEvents>,
    snapshotTrack,
    snapshotTrackGeneral: snapshotTrack as () => Track<GeneralEvents>,
    current,
    update,
  };
}
