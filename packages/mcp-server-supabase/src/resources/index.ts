import type { Resource } from '@supabase/mcp-utils';
import type { McpAppsTelemetry } from '../apps/telemetry.js';
import { type DisplayModes, getAppResources } from './app-resources.js';

export type ResourceSetOptions = {
  /** Whether MCP Apps views are listed and readable, hidden for rollback drain, or absent. */
  apps: 'visible' | 'hidden' | 'none';
  /** The server's feature groups: a disabled group's views are left out. */
  enabledFeatures: ReadonlySet<string>;
  /** The normalised telemetry config, which the views' CSP must allow. */
  telemetry?: McpAppsTelemetry.Config;
  /** The display modes views may declare. Inline only when absent. */
  allowedDisplayModes?: DisplayModes;
};

/** Composes the resources a request can list and read. */
export function getResources({
  apps,
  enabledFeatures,
  telemetry,
  allowedDisplayModes,
}: ResourceSetOptions): Resource[] {
  if (apps === 'none') return [];
  return getAppResources({
    enabledFeatures,
    hidden: apps === 'hidden',
    telemetry: apps === 'visible' ? telemetry : undefined,
    allowedDisplayModes: apps === 'visible' ? allowedDisplayModes : undefined,
  });
}
