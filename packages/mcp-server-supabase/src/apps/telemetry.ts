/**
 * MCP Apps telemetry types, shared by the server and the views. Internal and
 * type-only: the `mcp-ui` package imports these from source (see its
 * `tsconfig.json` `paths`); the package does not export them.
 *
 * This module is a leaf: the views type-check it from source, so it must not
 * import anything that only the server can resolve.
 */
export declare namespace McpAppsTelemetry {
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
    /** The PostHog project API key (public, write-only). */
    posthogKey: string;
  };

  /** Tool result `_meta` key that carries `Config`. */
  export type MetaKey = 'supabase.com/telemetry';
}
