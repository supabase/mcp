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
import showQueryHtml from '@supabase/mcp-ui/show-query.html';
import type { McpAppsTelemetry } from '../apps/telemetry.js';
import type { FeatureGroup } from '../types.js';

export const CREATE_PROJECT_UI_URI = 'ui://supabase/create-project';
export const CREATE_BRANCH_UI_URI = 'ui://supabase/create-branch';
export const SHOW_ISSUES_UI_URI = 'ui://supabase/show-issues';
export const SHOW_QUERY_UI_URI = 'ui://supabase/show-query';

/** The display modes a view declares, in order of preference. */
export type DisplayModes = readonly [McpUiDisplayMode, ...McpUiDisplayMode[]];

/**
 * The display modes a view declares at `ui/initialize` are carried by the
 * built HTML in a `<meta name="supabase-display-modes">`, which the view reads
 * before it connects (see `use-display-mode.ts` in `@supabase/mcp-ui`). The
 * built HTML declares inline only; that is the placeholder to rewrite.
 */
const displayModesMarker = (displayModes: DisplayModes) =>
  `name="supabase-display-modes" content="${displayModes.join(' ')}"`;
export const DISPLAY_MODES_PLACEHOLDER = displayModesMarker(['inline']);

/** `html` with its display-modes placeholder declaring `displayModes`. */
export function withDisplayModes(html: string, displayModes: DisplayModes) {
  return html.replace(
    DISPLAY_MODES_PLACEHOLDER,
    displayModesMarker(displayModes)
  );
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
      // Gated, with fullscreen, by the OpenAI-named `openaiPluginExtensions`.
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
   * modes that are listed here, in its own order of preference, or inline
   * when none is.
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
 * `allowedDisplayModes`, each view declares those of its own modes that are
 * allowed.
 */
export function getAppResources({
  enabledFeatures,
  hidden = false,
  telemetry,
  allowedDisplayModes = ['inline'],
}: AppResourcesOptions = {}): Resource[] {
  const view = (html: string, displayModes: DisplayModes = ['inline']) => {
    const [first, ...rest] = displayModes.filter((mode) =>
      allowedDisplayModes.includes(mode)
    );
    const served: DisplayModes = first ? [first, ...rest] : ['inline'];
    return {
      html: withDisplayModes(html, served),
      meta: viewMeta({ telemetry, displayModes: served }),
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
    [
      'database',
      appResource(
        SHOW_QUERY_UI_URI,
        'Query view',
        "A SQL query's results for the show_query tool.",
        showQueryHtml,
        meta,
        hidden
      ),
    ],
  ];
  return views.flatMap(([feature, view]) =>
    !enabledFeatures || enabledFeatures.has(feature) ? [view] : []
  );
}
