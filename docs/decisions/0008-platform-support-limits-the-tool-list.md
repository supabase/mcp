---
status: proposed
date: 2025-08-27
applies-to: packages/mcp-server-supabase/src/platform/types.ts, packages/mcp-server-supabase/src/server.ts, packages/mcp-server-supabase/src/tools/
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/103
---

# List only tools the platform can run

## Decision

A platform can supply just the groups of operations it supports. The server uses those operations to decide which tools it can offer.

## How to apply

Check for the group or method a tool needs. For example, a platform can offer database tools without supplying account operations. Test the tool list with and without the required operation.

**Enforced by:** `packages/mcp-server-supabase/src/server.test.ts` checks which tools appear on platforms with different support for logs, notebooks and feedback.

## Context

A self-hosted Supabase instance can run SQL but may have no accounts or branches to manage. We also wanted to bring hosted tools online one group at a time.

## Alternatives

Require every platform to implement every operation. That would rule out platforms that can only run some of the tools.

## Consequences

Two hosts can run the same server version and return different lists. Clients need to discover the tools on their connection.

## References

- [Allow platforms to supply a subset of operations](https://github.com/supabase/mcp/pull/103)
- [Hosts supply the platform operations that tools call](0007-hosts-supply-platform-operations.md)
