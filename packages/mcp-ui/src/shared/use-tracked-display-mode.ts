import type { McpUiDisplayMode } from '@modelcontextprotocol/ext-apps';
import { useCallback, useEffect, useRef } from 'react';
import type { OwnEvents } from './telemetry';
import { generalOnly, type ViewTelemetry } from './use-view-telemetry';

export type TrackedDisplayModeOptions<Own extends OwnEvents> = {
  /** The display mode in the host context as of this render, if any. */
  displayMode: McpUiDisplayMode | undefined;
  /** Sends the events, and has the app (see `useViewTelemetry`). */
  telemetry: ViewTelemetry<Own>;
};

export type TrackedDisplayMode = {
  /**
   * The display mode the view is shown in, for product events: the host's
   * answer to the last `requestDisplayMode`, or its host context, whichever
   * came last. Undefined until the host says. Stable.
   */
  currentDisplayMode: () => McpUiDisplayMode | undefined;
  /**
   * Asks the host to show the view in `mode`, and resolves with the mode the
   * host set. Tracks a change it makes with `source: 'expand_button'`, and an
   * unchanged answer as `mcp_app_display_mode_declined`. Rejects when the
   * request fails or the app isn't connected. Stable.
   */
  requestDisplayMode: (mode: McpUiDisplayMode) => Promise<McpUiDisplayMode>;
};

/**
 * Tracks each change of a view's display mode (`mcp_app_display_mode_changed`),
 * whether the host made it or answered the expand button with it, and asks
 * the host for a new mode on the button's behalf.
 */
export function useTrackedDisplayMode<Own extends OwnEvents>(
  options: TrackedDisplayModeOptions<Own>
): TrackedDisplayMode {
  const { displayMode } = options;
  const { track, snapshotTrack, current } = options.telemetry;
  // The display mode as telemetry has it (see `currentDisplayMode`), and how
  // many expand requests are in flight. A change is recorded once: by the
  // expand button's answer or by the host context, whichever comes first;
  // the other then finds the mode already recorded. The first mode the host
  // reports is where the view opened, not a change.
  const recordedMode = useRef<McpUiDisplayMode>(undefined);
  const requesting = useRef(0);
  useEffect(() => {
    if (!displayMode) return;
    const from = recordedMode.current;
    recordedMode.current = displayMode;
    if (!from || from === displayMode) return;
    generalOnly(track)('mcp_app_display_mode_changed', {
      from,
      to: displayMode,
      // The host may report the change before it answers the request.
      source: requesting.current > 0 ? 'expand_button' : 'host',
    });
  }, [displayMode, track]);
  const currentDisplayMode = useCallback(
    () => recordedMode.current ?? current().app?.getHostContext()?.displayMode,
    [current]
  );
  const requestDisplayMode = useCallback(
    async (mode: McpUiDisplayMode) => {
      const app = current().app;
      if (!app) throw new Error('The view is not connected.');
      const before = currentDisplayMode() ?? 'inline';
      // The view instance as of the click, not a newer one by the answer.
      const trackRequest = generalOnly(snapshotTrack());
      requesting.current += 1;
      try {
        const { mode: answered } = await app.requestDisplayMode({ mode });
        if (answered === before) {
          trackRequest('mcp_app_display_mode_declined', {});
        } else if (answered !== recordedMode.current) {
          trackRequest('mcp_app_display_mode_changed', {
            from: recordedMode.current ?? before,
            to: answered,
            source: 'expand_button',
          });
          recordedMode.current = answered;
        }
        return answered;
      } finally {
        requesting.current -= 1;
      }
    },
    [current, currentDisplayMode, snapshotTrack]
  );
  return { currentDisplayMode, requestDisplayMode };
}
