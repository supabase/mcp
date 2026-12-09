import type { McpAppsTelemetry } from '../apps/telemetry.js';

/**
 * Parses a delimited list of items into an array,
 * trimming whitespace and filtering out empty items.
 *
 * Default delimiter is a comma (`,`).
 */
export function parseList(list: string, delimiter = ','): string[] {
  const items = list.split(delimiter).map((feature) => feature.trim());
  return items.filter((feature) => feature !== '');
}

/**
 * MCP Apps telemetry config from `SUPABASE_MCP_POSTHOG_KEY` and
 * `SUPABASE_MCP_POSTHOG_HOST`, only when both are set. For the CLI and local
 * dev server; the library itself never reads the environment.
 */
export function appsTelemetryFromEnv(
  env: Record<string, string | undefined>
): McpAppsTelemetry.Config | undefined {
  const posthogKey = env.SUPABASE_MCP_POSTHOG_KEY;
  const posthogHost = env.SUPABASE_MCP_POSTHOG_HOST;
  return posthogKey && posthogHost ? { posthogHost, posthogKey } : undefined;
}
