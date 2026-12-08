import type { App } from '@modelcontextprotocol/ext-apps';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import { useCallback, useRef, useState } from 'react';
import {
  capture,
  type GeneralEvents,
  type OwnEvents,
  type Track,
  type ViewEvents,
  viewEvents,
} from './telemetry';

/** What `track` sends with: the telemetry config, view instance and app. */
export type TelemetryState = {
  config?: McpAppsTelemetry.Config;
  viewInstanceId?: string;
  app?: App;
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

export type ViewTelemetry<Own extends OwnEvents> = {
  /**
   * Sends a product event: a general one or one of the view's `events`.
   * Stable, and a no-op until `update` has given it a config, a view instance
   * ID and the app.
   */
  track: Track<ViewEvents<Own>>;
  /**
   * Returns a `track` fixed to what it sends with now, for an event sent
   * after an await: a newer tool result while it waits doesn't take the event
   * over. Stable.
   */
  snapshotTrack: () => Track<ViewEvents<Own>>;
  /** What `track` sends with as of now. Stable. */
  current: () => Readonly<TelemetryState>;
  /** Changes what `track` sends with from now on. Stable. */
  update: (state: TelemetryState) => void;
};

/**
 * A view's `track` as `useMcpView` and its sub-hooks use it, for the general
 * events they send themselves. Sound: a view's own events can't redeclare a
 * general one (see `OwnEvents`).
 */
export const generalOnly = <Own extends OwnEvents>(
  track: Track<ViewEvents<Own>>
) => track as Track<GeneralEvents>;

/**
 * Sends a view's product events (see `telemetry.ts`) with what the view
 * learns as it runs: the telemetry config and view instance ID from the tool
 * result, and the app once connected, which `update` hands it.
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
        capture(
          { events, config, view: telemetryView, viewInstanceId, host },
          event,
          properties
        );
      },
    [events, telemetryView]
  );
  const track = useCallback<Track<ViewEvents<Own>>>(
    (event, properties) => trackWith(telemetry.current)(event, properties),
    [trackWith]
  );
  const snapshotTrack = useCallback(
    () => trackWith({ ...telemetry.current }),
    [trackWith]
  );
  const current = useCallback(() => telemetry.current, []);
  const update = useCallback((state: TelemetryState) => {
    Object.assign(telemetry.current, state);
  }, []);
  return { track, snapshotTrack, current, update };
}
