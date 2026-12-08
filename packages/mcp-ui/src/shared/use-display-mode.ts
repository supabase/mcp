import type {
  McpUiDisplayMode,
  McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import { useCallback, useState } from 'react';
import type { McpView } from './use-mcp-view';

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
 * How the view lays out: `fill` when the host fixes the container's height
 * (the view fills it and scrolls inside), `fit` otherwise (the view sets its
 * own height, as inline).
 */
export type Layout = 'fit' | 'fill';

/**
 * The layout for a host context: `fill` once the host reports a fixed
 * `containerDimensions.height`, `fit` otherwise, including fullscreen before
 * the host has measured the container.
 */
export function layoutOf(hostContext: McpUiHostContext | undefined): Layout {
  const dimensions = hostContext?.containerDimensions;
  return dimensions &&
    'height' in dimensions &&
    typeof dimensions.height === 'number'
    ? 'fill'
    : 'fit';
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
  /** `fill` when the container has a fixed height, `fit` otherwise. */
  layout: Layout;
};

/**
 * The view's display mode, from the host context (host-initiated changes
 * arrive there) and from the host's answer to `expand`. `expand` asks through
 * the view's `requestDisplayMode`, which records the change, or the decline,
 * in telemetry.
 */
export function useDisplayMode(
  view: Pick<
    McpView<unknown>,
    'app' | 'hostContext' | 'displayModes' | 'requestDisplayMode'
  >
): DisplayMode {
  const { app, hostContext, displayModes, requestDisplayMode } = view;
  const hostMode = hostContext?.displayMode;

  // The host's answer to `expand`, until the host context reports a new mode.
  const [answer, setAnswer] = useState<McpUiDisplayMode>();
  const [seenHostMode, setSeenHostMode] = useState(hostMode);
  if (hostMode !== seenHostMode) {
    setSeenHostMode(hostMode);
    setAnswer(undefined);
  }
  const mode = answer ?? hostMode ?? 'inline';

  const canExpand =
    Boolean(app) &&
    displayModes.includes('fullscreen') &&
    (hostContext?.availableDisplayModes?.includes('fullscreen') ?? false) &&
    mode === 'inline';

  const expand = useCallback(async () => {
    if (!requestDisplayMode) return;
    try {
      setAnswer(await requestDisplayMode('fullscreen'));
    } catch {
      // The host couldn't change the mode: the view stays as it is.
    }
  }, [requestDisplayMode]);

  return { mode, canExpand, expand, layout: layoutOf(hostContext) };
}
