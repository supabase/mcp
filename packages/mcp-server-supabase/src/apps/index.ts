/**
 * Gating for MCP Apps (https://modelcontextprotocol.io/extensions/apps/overview).
 * The views are registered in `resources/app-resources.ts`.
 */
import {
  EXTENSION_ID,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import {
  CLIENT_CAPABILITIES_META_KEY,
  isSpecType,
  type ServerContext,
} from '@modelcontextprotocol/server';
import { MODERN_PROTOCOL_VERSION } from '../types.js';
import {
  CREATE_BRANCH_UI_URI,
  CREATE_PROJECT_UI_URI,
  SHOW_ISSUES_UI_URI,
} from '../resources/app-resources.js';

/**
 * Whether the server is handling a modern-era request whose envelope advertises
 * the MCP Apps extension.
 */
export function clientSupportsApps(
  ctx: ServerContext | undefined,
  negotiatedProtocolVersion: string | undefined
): boolean {
  if (
    negotiatedProtocolVersion === undefined ||
    negotiatedProtocolVersion < MODERN_PROTOCOL_VERSION
  ) {
    return false;
  }

  const envelope = ctx?.mcpReq.envelope;
  if (!envelope || !(CLIENT_CAPABILITIES_META_KEY in envelope)) return false;

  const capabilities = envelope[CLIENT_CAPABILITIES_META_KEY];
  if (!isSpecType.ClientCapabilities(capabilities)) return false;

  const mimeTypes = capabilities.extensions?.[EXTENSION_ID]?.mimeTypes;
  return Array.isArray(mimeTypes) && mimeTypes.includes(RESOURCE_MIME_TYPE);
}

/** Declares MCP Apps support in `capabilities.extensions`. */
export const APPS_EXTENSIONS = {
  [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] },
};

/** Tool result `_meta` key with the dashboard base URL the server links to. */
export const DASHBOARD_URL_META_KEY = 'supabase.com/dashboardUrl';

/**
 * Tool result `_meta` key with the data a view renders. Hosts do not give
 * `_meta` to the model, so the model reads only the result's `content`.
 */
export const VIEW_DATA_META_KEY = 'supabase.com/view';

/** Tool result `_meta` key with the server-minted view instance ID for telemetry joins. */
export const VIEW_INSTANCE_ID_META_KEY = 'supabase.com/viewInstanceId';

/** Canonical view names shared by backend logs and frontend events. */
export type McpAppView = 'issues' | 'create_project' | 'create_branch';

export type McpAppTrigger = 'agent' | 'ui_refresh';

const MCP_APP_VIEW_BY_URI: Readonly<Record<string, McpAppView>> = {
  [SHOW_ISSUES_UI_URI]: 'issues',
  [CREATE_PROJECT_UI_URI]: 'create_project',
  [CREATE_BRANCH_UI_URI]: 'create_branch',
};

export function getMcpAppViewForUri(uri: unknown): McpAppView | undefined {
  return typeof uri === 'string' ? MCP_APP_VIEW_BY_URI[uri] : undefined;
}
