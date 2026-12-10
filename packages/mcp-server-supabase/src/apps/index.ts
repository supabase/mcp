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
  SHOW_QUERY_UI_URI,
} from '../resources/app-resources.js';
import type { McpAppsTelemetry } from './telemetry.js';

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

export {
  DASHBOARD_URL_META_KEY,
  TELEMETRY_META_KEY,
  VIEW_DATA_META_KEY,
  VIEW_INSTANCE_ID_META_KEY,
  VIEW_NAME_META_KEY,
} from './meta-keys.js';

export { normalizeAppsTelemetry } from './telemetry-config.js';

/** Canonical view names shared by backend logs and frontend events. */
export type McpAppView = McpAppsTelemetry.View;

/**
 * Who caused a tool call's load: the `agent` (the model called a view-opening
 * tool) or the view (`ui`: the user's action in the view, such as a
 * refresh, a category switch or paging, made the view call an app-only tool).
 */
export type McpAppTrigger = 'agent' | 'ui';

const MCP_APP_VIEW_BY_URI: Readonly<Record<string, McpAppView>> = {
  [SHOW_ISSUES_UI_URI]: 'issues',
  [SHOW_QUERY_UI_URI]: 'query',
  [CREATE_PROJECT_UI_URI]: 'create_project',
  [CREATE_BRANCH_UI_URI]: 'create_branch',
};

export function getMcpAppViewForUri(uri: unknown): McpAppView | undefined {
  return typeof uri === 'string' ? MCP_APP_VIEW_BY_URI[uri] : undefined;
}
