/**
 * Types shared by the server and the MCP Apps views for product telemetry.
 * Grouped as `McpAppsTelemetry` by `telemetry.ts`; import them from there.
 *
 * This module is a leaf: the views type-check it from source, so it must not
 * import anything that only the server can resolve.
 */

/** Canonical view names shared by backend logs and frontend events. */
export type View = 'issues' | 'query' | 'create_project' | 'create_branch';

/** Who asked the issues view to refresh: the user's button or the model. */
export type RefreshTrigger = 'user' | 'agent';

/**
 * What the server sends a view under `MetaKey` when the embedder configured
 * telemetry. The key is a PostHog project key: public and write-only.
 */
export type Config = {
  /** The PostHog ingest origin, e.g. `https://us.i.posthog.com`. */
  posthogHost: string;
  /** The PostHog project API key. */
  posthogKey: string;
};

/** Tool result `_meta` key that carries `Config`. */
export type MetaKey = 'supabase.com/telemetry';
