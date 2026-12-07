import {
  createMcpHandler,
  type CreateMcpHandlerOptions,
} from '@modelcontextprotocol/server';

import {
  createModernSupabaseMcpServer,
  type SupabaseMcpServerOptions,
} from '../server.js';

/**
 * The transport options of the SDK's `createMcpHandler` that a host may
 * choose. Both are optional and the defaults match the hosted endpoint.
 */
export type SupabaseMcpHandlerOptions = Pick<
  CreateMcpHandlerOptions,
  'legacy' | 'onerror'
>;

// Modern protocol by default: created with `legacy: 'reject'`, so a client that
// speaks just the 2025-era protocol gets an HTTP 400 instead of being served.
// A host that must serve those clients passes `{ legacy: 'stateless' }`.
export function createSupabaseMcpHandler(
  options: SupabaseMcpServerOptions,
  handlerOptions: SupabaseMcpHandlerOptions = {}
) {
  return createMcpHandler(() => createModernSupabaseMcpServer(options), {
    legacy: handlerOptions.legacy ?? 'reject',
    onerror: handlerOptions.onerror,
  });
}
