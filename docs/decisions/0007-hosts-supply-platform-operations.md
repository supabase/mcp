---
status: proposed
date: 2025-05-28
applies-to: packages/mcp-server-supabase/src/platform/, packages/mcp-server-supabase/src/tools/
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/78
---

# Hosts supply the platform operations that tools call

## Decision

The host passes a `SupabasePlatform` to the MCP server. Tools use that platform to work with Supabase projects. The host chooses how to run each operation.

## How to apply

For example, `execute_sql` calls the platform's `executeSql` method. Keep the HTTP request in the API platform. A host that can run the same operation directly can supply its own method.

**Enforced by:** The `SupabasePlatform` type in `packages/mcp-server-supabase/src/platform/types.ts` defines the operations. Nothing checks for direct API calls in tools.

## Context

The local server calls the Management API over HTTP. We also wanted to run the MCP server inside that API, where the same services are already in reach.

## Alternatives

Keep HTTP calls in the tools. The Management API would have to call its own routes to do the work.

## Consequences

Both hosts can use the same tools. When a tool needs a new operation, each host that supports it needs an implementation.

## References

- [Why the server takes a platform](https://github.com/supabase/mcp/pull/78)
