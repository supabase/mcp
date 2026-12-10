/**
 * The `_meta` keys the server and the MCP Apps views share. The `mcp-ui`
 * package imports and bundles this module from source (see its `tsconfig.json`
 * `paths` and `vite.config.ts` `resolve.alias`), so it must stay
 * dependency-free: no runtime imports, only types from `./telemetry.js`.
 */
import type { McpAppsTelemetry } from './telemetry.js';

/** Tool result `_meta` key with the dashboard base URL the server links to. */
export const DASHBOARD_URL_META_KEY = 'supabase.com/dashboardUrl';

/**
 * Tool result `_meta` key with the data a view renders. Hosts do not give
 * `_meta` to the model, so the model reads only the result's `content`.
 */
export const VIEW_DATA_META_KEY = 'supabase.com/view';

/** Tool result `_meta` key with the server-minted view instance ID for telemetry joins. */
export const VIEW_INSTANCE_ID_META_KEY = 'supabase.com/viewInstanceId';

/** Request `_meta` key in which a view names itself on the tool calls it makes. */
export const VIEW_NAME_META_KEY = 'supabase.com/viewName';

/**
 * Tool result `_meta` key with the PostHog config a view sends its product
 * events to. Only present when the embedder configured `appsTelemetry`.
 */
export const TELEMETRY_META_KEY =
  'supabase.com/telemetry' satisfies McpAppsTelemetry.MetaKey;
