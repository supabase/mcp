import type { Resource } from '@supabase/mcp-utils';
import { getAppResources } from './app-resources.js';

export type ResourceSetOptions = {
  /** Whether MCP Apps views are listed and readable, hidden for rollback drain, or absent. */
  apps: 'visible' | 'hidden' | 'none';
  /** The server's feature groups: a disabled group's views are left out. */
  enabledFeatures: ReadonlySet<string>;
};

/** Composes the resources a request can list and read. */
export function getResources({
  apps,
  enabledFeatures,
}: ResourceSetOptions): Resource[] {
  if (apps === 'none') return [];
  return getAppResources({ enabledFeatures, hidden: apps === 'hidden' });
}
