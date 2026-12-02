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

export type ExperimentalAppsOption = boolean | 'force';

/**
 * Whether this request gets MCP Apps: `'force'` always enables them (for
 * headless evals/testing), otherwise the flag must be on and the client must
 * advertise the extension.
 */
export function appsEnabled(
  experimentalApps: ExperimentalAppsOption,
  ctx: ServerContext | undefined
): boolean {
  if (!experimentalApps) return false;
  if (experimentalApps === 'force') return true;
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
