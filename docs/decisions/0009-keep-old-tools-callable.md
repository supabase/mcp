---
status: proposed
date: 2026-07-14
applies-to: CONTRIBUTING.md, packages/mcp-utils/src/server.ts, packages/mcp-server-supabase/src/tools/
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/330
---

# Keep old tools callable while clients switch

## Decision

Treat `tools/list` as a public API. When replacing a tool, remove it from the list before removing support for calls to it.

## How to apply

Add the replacement and set `hidden: true` on the old tool. Check that `tools/list` omits the old name and `tools/call` still accepts the old arguments. Follow the [breaking change policy](../../CONTRIBUTING.md#breaking-changes) before removing the old tool.

**Enforced by:** `packages/mcp-utils/src/server.test.ts` checks that a hidden tool still runs. `packages/mcp-server-supabase/src/server.test.ts` checks this for `get_logs` when `query_logs` replaces it.

## Context

ChatGPT snapshots the tool list when a plugin is submitted and keeps it until a new plugin version is published. Its calls still go to the live server, so a new server release does not update that list.

## Alternatives

Replace the tool in one release and let the model adapt. A model that still sees the old list has no way to know the new name.

## Consequences

We maintain both versions until clients switch. Hiding a tool changes discovery only. It does not block access.

## References

- [Why tool changes need a migration period](https://github.com/supabase/mcp/pull/330)
- [Hide a tool while keeping it callable](https://github.com/supabase/mcp/pull/334)
