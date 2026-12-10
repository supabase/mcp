/**
 * MCP Apps views (https://modelcontextprotocol.io/extensions/apps/overview)
 * that hosts (Claude, ChatGPT, etc.) render for tool results.
 *
 * Each view is built from `packages/mcp-ui` into a self-contained HTML file
 * and inlined into this bundle as a string at build time, so serving one is a
 * static read. Tools link to a view with `_meta: { ui: { resourceUri } }`.
 */
import type { McpUiResourceMeta } from '@modelcontextprotocol/ext-apps';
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

// Sent to every MCP Apps client, whether or not `openaiPluginExtensions` is
// set. It only restates that the views render inline, which the view's own
// handshake already declares, so it is safe for any host. The flag gates
// nothing yet; it is reserved for opt-in OpenAI surfaces such as fullscreen.
export const OPENAI_UI_META = {
  availableDisplayModes: ['inline'],
};

type ViewMeta = { ui: McpUiResourceMeta; 'openai/ui': object };

function viewMeta(telemetry: McpAppsTelemetry.Config | undefined): ViewMeta {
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
    },
    'openai/ui': OPENAI_UI_META,
  };
}

export type AppResourcesOptions = {
  enabledFeatures?: ReadonlySet<string>;
  hidden?: boolean;
  telemetry?: McpAppsTelemetry.Config;
};

function appResource(
  uri: string,
  name: string,
  description: string,
  html: string,
  meta: ViewMeta,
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
 * `telemetry` (already normalised), the views may connect to its host.
 */
export function getAppResources({
  enabledFeatures,
  hidden = false,
  telemetry,
}: AppResourcesOptions = {}): Resource[] {
  const meta = viewMeta(telemetry);
  const views: [FeatureGroup, Resource][] = [
    [
      'account',
      appResource(
        CREATE_PROJECT_UI_URI,
        'Create project view',
        'Live provisioning progress for the create_project tool.',
        createProjectHtml,
        meta,
        hidden
      ),
    ],
    [
      'branching',
      appResource(
        CREATE_BRANCH_UI_URI,
        'Create branch view',
        'Live setup progress for the create_branch tool.',
        createBranchHtml,
        meta,
        hidden
      ),
    ],
    [
      'debugging',
      appResource(
        SHOW_ISSUES_UI_URI,
        'Issues view',
        "A project's security, performance and health issues for the show_issues tool.",
        showIssuesHtml,
        meta,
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
