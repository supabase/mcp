/**
 * The MCP Apps telemetry config check, run by the server on the embedder's
 * config and again by the views on what they receive. The `mcp-ui` package
 * imports and bundles this module from source (see its `tsconfig.json`
 * `paths` and `vite.config.ts` `resolve.alias`), so it must stay
 * dependency-free: no imports but types from `./telemetry.js`.
 */
import type { McpAppsTelemetry } from './telemetry.js';

/**
 * Tool result `_meta` key with the PostHog config a view sends its product
 * events to. Only present when the embedder configured `appsTelemetry`.
 */
export const TELEMETRY_META_KEY =
  'supabase.com/telemetry' satisfies McpAppsTelemetry.MetaKey;

/** A PostHog project key: the `phc_` prefix and at least one more character. */
const POSTHOG_PROJECT_KEY = /^phc_./;

/**
 * `config` if it is a usable telemetry config, else `undefined`. The key,
 * trimmed, must be a PostHog project key: `phc_` followed by at least one
 * character. Anything else (a personal API key, `phx_`, included) is rejected,
 * so a secret never reaches the views. The host must be a bare `https:`
 * origin: no credentials, and no path (but `/`), query or fragment. Bad config
 * turns telemetry off rather than failing the server or the view.
 */
export function normalizeAppsTelemetry(
  config: unknown
): McpAppsTelemetry.Config | undefined {
  if (typeof config !== 'object' || config === null) return;
  const { posthogHost, posthogKey: rawKey } = config as Record<string, unknown>;
  const posthogKey = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!POSTHOG_PROJECT_KEY.test(posthogKey)) return;
  if (typeof posthogHost !== 'string') return;
  let url: URL;
  try {
    url = new URL(posthogHost);
  } catch {
    return;
  }
  if (url.protocol !== 'https:') return;
  if (url.username || url.password) return;
  if (url.pathname !== '/' || url.search || url.hash) return;
  return { posthogHost: url.origin, posthogKey };
}
