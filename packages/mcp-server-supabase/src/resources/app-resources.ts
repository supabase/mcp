/**
 * MCP Apps views (https://modelcontextprotocol.io/extensions/apps/overview)
 * that hosts (Claude, ChatGPT, etc.) render for tool results.
 *
 * Each view is built from `packages/mcp-ui` into a self-contained HTML file
 * and inlined into this bundle as a string at build time, so serving one is a
 * static read. Tools link to a view with `_meta: { ui: { resourceUri } }`.
 */
import type {
  McpUiDisplayMode,
  McpUiResourceMeta,
} from '@modelcontextprotocol/ext-apps';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { resource, type Resource } from '@supabase/mcp-utils';
import createBranchHtml from '@supabase/mcp-ui/create-branch.html';
import createProjectHtml from '@supabase/mcp-ui/create-project.html';
import showIssuesHtml from '@supabase/mcp-ui/show-issues.html';
import type { McpAppsTelemetry } from '../apps/telemetry.js';
import type { FeatureGroup } from '../types.js';

export const CREATE_PROJECT_UI_URI = 'ui://supabase/create-project';
export const CREATE_BRANCH_UI_URI = 'ui://supabase/create-branch';
export const SHOW_ISSUES_UI_URI = 'ui://supabase/show-issues';

type DisplayMode = McpUiDisplayMode;
/** The display modes a view declares, in order of preference. */
export type DisplayModes = [DisplayMode, ...DisplayMode[]];

/**
 * The display modes a view declares at `ui/initialize` are carried by the
 * built HTML in a `<meta name="supabase-display-modes">`, which the view reads
 * before it connects (see `use-display-mode.ts` in `@supabase/mcp-ui`). The
 * built HTML declares inline only; that is the placeholder to rewrite.
 */
const displayModesMarker = (displayModes: readonly DisplayMode[]) =>
  `name="supabase-display-modes" content="${displayModes.join(' ')}"`;
const DISPLAY_MODES_PLACEHOLDER = displayModesMarker(['inline']);

/**
 * The HTML and display modes a view serves: those of its own `displayModes`
 * that are in `allowedDisplayModes`, in the view's order of preference, or
 * inline when none is. A view whose HTML has no marker to rewrite can only
 * declare inline, so the HTML and the metadata always agree.
 */
export function withDisplayModes({
  html,
  displayModes,
  allowedDisplayModes,
}: {
  html: string;
  displayModes: DisplayModes;
  allowedDisplayModes: DisplayModes;
}): { html: string; displayModes: DisplayModes } {
  const [first, ...rest] = displayModes.filter((mode) =>
    allowedDisplayModes.includes(mode)
  );
  const served: DisplayModes = first ? [first, ...rest] : ['inline'];
  if (served.length === 1 && served[0] === 'inline') {
    return { html, displayModes: served };
  }
  if (!html.includes(DISPLAY_MODES_PLACEHOLDER)) {
    return { html, displayModes: ['inline'] };
  }
  return {
    html: html.replace(DISPLAY_MODES_PLACEHOLDER, displayModesMarker(served)),
    displayModes: served,
  };
}

type ViewMeta = { ui: McpUiResourceMeta; 'openai/ui': object };

/** The metadata for a view that declares `displayModes`, preferred first. */
export function viewMeta({
  telemetry,
  displayModes,
}: {
  telemetry?: McpAppsTelemetry.Config;
  displayModes: DisplayModes;
}): ViewMeta {
  return {
    ui: {
      // Views are fully inlined. Their only network requests are product
      // events, sent to the PostHog host when the embedder configured one.
      csp: {
        connectDomains: telemetry ? [telemetry.posthogHost] : [],
        resourceDomains: [],
      },
      // Views blend into the conversation instead of sitting in a host frame.
      prefersBorder: false,
      // Views let the user copy connection details.
      permissions: { clipboardWrite: {} },
      // Claude-only, outside the spec: Claude tries once to open the view in
      // its side panel. The view never requests fullscreen on load itself.
      ...(displayModes[0] !== 'inline' && {
        preferredDisplayMode: displayModes[0],
      }),
    },
    // ChatGPT has no preference field, so it takes the modes as listed.
    'openai/ui': { availableDisplayModes: [...displayModes] },
  };
}

export type AppResourcesOptions = {
  enabledFeatures?: ReadonlySet<string>;
  hidden?: boolean;
  telemetry?: McpAppsTelemetry.Config;
  /**
   * The display modes views may declare. Each view declares those of its own
   * modes that are listed here, in its own order of preference.
   */
  allowedDisplayModes?: DisplayModes;
};

function appResource(
  uri: string,
  name: string,
  description: string,
  { html, meta }: { html: string; meta: ViewMeta },
  hidden = false
): Resource {
  return resource(uri, {
    name,
    description,
    mimeType: RESOURCE_MIME_TYPE,
    ...(hidden && { hidden: true }),
    _meta: meta,
    // Hosts read `_meta` from the content first, so send it here too.
    read: async () => ({
      uri,
      mimeType: RESOURCE_MIME_TYPE,
      text: html,
      _meta: meta,
    }),
  });
}

/**
 * The views, each with the feature group of the tool it belongs to. With
 * `enabledFeatures`, only the views of those groups, as with the tools. With
 * `telemetry` (already normalised), the views may connect to its host. With
 * `allowedDisplayModes`, each view declares those of its own modes that are allowed.
 */
export function getAppResources({
  enabledFeatures,
  hidden = false,
  telemetry,
  allowedDisplayModes = ['inline'],
}: AppResourcesOptions = {}): Resource[] {
  const view = (html: string, displayModes: DisplayModes = ['inline']) => {
    const served = withDisplayModes({
      html,
      displayModes,
      allowedDisplayModes,
    });
    return {
      html: served.html,
      meta: viewMeta({ telemetry, displayModes: served.displayModes }),
    };
  };
  const views: [FeatureGroup, Resource][] = [
    [
      'account',
      appResource(
        CREATE_PROJECT_UI_URI,
        'Create project view',
        'Live provisioning progress for the create_project tool.',
        view(createProjectHtml),
        hidden
      ),
    ],
    [
      'branching',
      appResource(
        CREATE_BRANCH_UI_URI,
        'Create branch view',
        'Live setup progress for the create_branch tool.',
        view(createBranchHtml),
        hidden
      ),
    ],
    [
      'debugging',
      appResource(
        SHOW_ISSUES_UI_URI,
        'Issues view',
        "A project's security, performance and health issues for the show_issues tool.",
        view(showIssuesHtml, ['fullscreen', 'inline']),
        hidden
      ),
    ],
  ];
  return views.flatMap(([feature, view]) =>
    !enabledFeatures || enabledFeatures.has(feature) ? [view] : []
  );
}
