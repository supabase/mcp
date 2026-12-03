import type { Resource } from '@supabase/mcp-utils';
import { getAppResources } from './app-resources.js';

export type ResourceSetOptions = {
  /** Whether this request gets MCP Apps views (see `appsEnabled`). */
  apps: boolean;
  /** The server's feature groups: a disabled group's views are left out. */
  enabledFeatures: ReadonlySet<string>;
};

/** Composes the resources a request can list and read. */
export function getResources({
  apps,
  enabledFeatures,
}: ResourceSetOptions): Resource[] {
  return apps ? getAppResources(enabledFeatures) : [];
}
