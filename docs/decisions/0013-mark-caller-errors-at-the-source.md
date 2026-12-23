---
status: proposed
date: 2026-10-22
applies-to: packages/mcp-utils/src/errors.ts, packages/mcp-server-supabase/src/tools/, packages/mcp-server-supabase/src/content-api/
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/480
---

# Mark MCP caller errors at the source

## Decision

When a tool knows the caller sent bad input, it throws `ToolCallerError`. Hosts treat a plain `Error` as a service fault unless they have clear evidence the caller caused it.

## How to apply

For `search_docs`, mark an invalid query as a caller error. Leave a failed connection to the docs service as a service fault. Use `isToolCallerError` to read the marker in the host.

**Enforced by:** `packages/mcp-server-supabase/src/index.test.ts` checks that the guard accepts errors from another copy of the package and rejects plain errors. `packages/mcp-server-supabase/src/server.test.ts` checks that bad arguments reach the host as caller errors.

## Context

Only the tool may know why a call failed. Counting bad input as a service fault hides real failures in the error rate. Treating every error as bad input can hide a service outage.

## Alternatives

An `instanceof` check can miss the marker when the host and tool load separate copies of the package.

## Consequences

Tool authors must mark each known input error. Until they do, hosts can count those mistakes as service faults.

## References

- [Shared error type and guard](https://github.com/supabase/mcp/pull/480)
- [How the host learns about invalid calls](https://github.com/supabase/mcp/pull/543)
