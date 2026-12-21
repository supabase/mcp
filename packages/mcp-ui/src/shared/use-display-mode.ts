import type {
  App,
  McpUiDisplayMode,
  McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GeneralTelemetry } from './use-view-telemetry';

/** The display modes a view may declare. */
export type ViewDisplayMode = Extract<
  McpUiDisplayMode,
  'inline' | 'fullscreen'
>;

/**
 * The `<meta>` in a view's HTML that names the display modes it declares,
 * space-separated. The server writes it at `resources/read`
 * (`withDisplayModes` in mcp-server-supabase
 * `src/resources/app-resources.ts`).
 */
export const DISPLAY_MODES_META_NAME = 'supabase-display-modes';

const INLINE_ONLY: readonly ViewDisplayMode[] = ['inline'];
const FULLSCREEN_AND_INLINE: readonly ViewDisplayMode[] = [
  'fullscreen',
  'inline',
];

/**
 * The display modes the view declares at `ui/initialize`, from its HTML:
 * `['fullscreen', 'inline']` when the marker lists `fullscreen`, otherwise
 * `['inline']`. The view always works inline, so inline is always declared.
 * Nothing else is ever declared: Claude fails `ui/initialize` on an unknown
 * mode, so a marker that is missing or malformed means inline only.
 */
export function declaredDisplayModes(
  doc: Document | undefined = globalThis.document
): readonly ViewDisplayMode[] {
  const content = doc
    ?.querySelector(`meta[name="${DISPLAY_MODES_META_NAME}"]`)
    ?.getAttribute('content');
  const modes = content?.split(/\s+/) ?? [];
  return modes.includes('fullscreen') ? FULLSCREEN_AND_INLINE : INLINE_ONLY;
}

/**
 * How the view lays out: `fill` when the host fixes the container's height,
 * or caps it in fullscreen (the view fills it and scrolls inside), `fit`
 * otherwise (the view sets its own height, as inline).
 */
export type Layout = 'fit' | 'fill';

/**
 * The layout for a host context: `fill` once the host reports a fixed
 * `containerDimensions.height`, or a `maxHeight` in fullscreen (see
 * `cappedHeightOf`); `fit` otherwise, including fullscreen before the host
 * has measured the container, and inline under a cap.
 */
export function layoutOf(hostContext: McpUiHostContext | undefined): Layout {
  const dimensions = hostContext?.containerDimensions;
  const fixed =
    dimensions &&
    'height' in dimensions &&
    typeof dimensions.height === 'number';
  return fixed || cappedHeightOf(hostContext) !== undefined ? 'fill' : 'fit';
}

/**
 * The height a fill layout takes when the host caps the container's height
 * in fullscreen rather than fixing it (ChatGPT): the cap. Such a host sizes
 * the container to what the view reports, so the view reports it. Undefined
 * otherwise.
 */
function cappedHeightOf(
  hostContext: McpUiHostContext | undefined
): number | undefined {
  const dimensions = hostContext?.containerDimensions;
  if (
    hostContext?.displayMode !== 'fullscreen' ||
    !dimensions ||
    'height' in dimensions
  )
    return undefined;
  return typeof dimensions.maxHeight === 'number'
    ? dimensions.maxHeight
    : undefined;
}

export type DisplayMode = {
  /** The mode the host shows the view in, `inline` until it says otherwise. */
  mode: McpUiDisplayMode;
  /**
   * Whether `expand` can work: the view declared fullscreen, the host offers
   * it, and the view is inline.
   */
  canExpand: boolean;
  /**
   * Asks the host for fullscreen. Call it only from a click or key press: the
   * view never asks on its own, and Claude refuses a request without one.
   * `mode` follows what the host answers, which may be no change. Never
   * rejects.
   */
  expand: () => Promise<void>;
  /** `fill` when the container has a fixed or capped height (see `layoutOf`). */
  layout: Layout;
  /**
   * In fill layout under a cap rather than a fixed height, the cap: the view
   * takes it as its height and reports it to the host. Undefined otherwise.
   */
  cappedHeight: number | undefined;
};

export type ViewDisplayModeOptions = {
  /** The connected app, `null` until the host handshake completes. */
  app: Pick<App, 'requestDisplayMode'> | null;
  /** The host context as of this render, if the host has sent one. */
  hostContext: McpUiHostContext | undefined;
  /** The display modes the view declared (see `declaredDisplayModes`). */
  declared: readonly ViewDisplayMode[];
  /** Records the mode and its changes in product telemetry. */
  telemetry: GeneralTelemetry;
};

/**
 * The view's display mode (see `McpView.display`): the host's answer to the
 * last `expand`, or the mode in its host context, whichever came last.
 *
 * Telemetry records the mode, which events with a `display_mode` carry, and
 * each change of it (`mcp_app_display_mode_updated`): from the host context,
 * or from the answer to `expand`, whichever comes first, as made by the
 * expand button while a request is in flight and by the host otherwise. The
 * first mode the host reports is where the view opened, not a change. An
 * answer with the mode unchanged is `mcp_app_display_mode_update_failed`.
 */
export function useViewDisplayMode({
  app,
  hostContext,
  declared,
  telemetry,
}: ViewDisplayModeOptions): DisplayMode {
  const { trackGeneral, snapshotTrackGeneral, current, update } = telemetry;
  const hostMode = hostContext?.displayMode;

  // The host's answer to `expand`, and the host context's mode as of the
  // click: the answer holds until the host context reports another mode.
  const [answer, setAnswer] = useState<{
    mode: McpUiDisplayMode;
    over: McpUiDisplayMode | undefined;
  }>();
  const holds = answer !== undefined && answer.over === hostMode;
  if (answer && !holds) setAnswer(undefined);
  const mode = (holds ? answer.mode : hostMode) ?? 'inline';

  // How many expand requests are in flight: a change the host context
  // reports meanwhile is the button's.
  const requesting = useRef(0);
  useEffect(() => {
    if (!hostMode) return;
    const from = current().displayMode;
    update({ displayMode: hostMode });
    if (!from || from === hostMode) return;
    trackGeneral('mcp_app_display_mode_updated', {
      from,
      to: hostMode,
      // The host may report the change before it answers the request.
      source: requesting.current > 0 ? 'expand_button' : 'host',
    });
  }, [hostMode, current, update, trackGeneral]);

  const canExpand =
    Boolean(app) &&
    declared.includes('fullscreen') &&
    (hostContext?.availableDisplayModes?.includes('fullscreen') ?? false) &&
    mode === 'inline';

  const expand = useCallback(async () => {
    if (!app) return;
    const before = current().displayMode ?? 'inline';
    // The view instance as of the click, not a newer one by the answer.
    const trackRequest = snapshotTrackGeneral();
    requesting.current += 1;
    let answered: McpUiDisplayMode;
    try {
      ({ mode: answered } = await app.requestDisplayMode({
        mode: 'fullscreen',
      }));
    } catch {
      // The host couldn't change the mode: the view stays as it is.
      return;
    } finally {
      requesting.current -= 1;
    }
    if (answered === before) {
      trackRequest('mcp_app_display_mode_update_failed', {});
      return;
    }
    // Recorded once: here, or by the host context if it reported it first.
    const recorded = current().displayMode;
    if (answered !== recorded) {
      trackRequest('mcp_app_display_mode_updated', {
        from: recorded ?? before,
        to: answered,
        source: 'expand_button',
      });
      update({ displayMode: answered });
    }
    setAnswer({ mode: answered, over: hostMode });
  }, [app, hostMode, current, update, snapshotTrackGeneral]);

  return {
    mode,
    canExpand,
    expand,
    layout: layoutOf(hostContext),
    cappedHeight: cappedHeightOf(hostContext),
  };
}
