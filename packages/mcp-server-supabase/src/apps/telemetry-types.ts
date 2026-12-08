/**
 * Types shared by the server and the MCP Apps views for product telemetry.
 * Grouped as `McpAppsTelemetry` by `telemetry.ts`; import them from there.
 * These are common to every view; one view's own types are grouped under its
 * name, such as `Issues`.
 *
 * This module is a leaf: the views type-check it from source, so it must not
 * import anything that only the server can resolve.
 */

export type * as Issues from './issues-telemetry-types.js';

/** Canonical view names shared by backend logs and frontend events. */
export type View = 'issues' | 'create_project' | 'create_branch';

/**
 * What changed a view's display mode: its expand button (the only request a
 * view makes), or the host by itself, on load (Claude's
 * `preferredDisplayMode`, ChatGPT's `openai/ui` list) or from its own controls.
 */
export type DisplayModeSource = 'expand_button' | 'host';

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
