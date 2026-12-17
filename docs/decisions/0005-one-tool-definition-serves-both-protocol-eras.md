---
status: proposed
date: 2026-08-20
applies-to: packages/mcp-server-supabase/src/server.ts, packages/mcp-server-supabase/src/tools/, packages/mcp-server-supabase/src/transports/, packages/mcp-server-supabase/src/cli.ts
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/358
---

# One tool definition serves both protocol eras

## Decision

Over stdio and local HTTP, one tool definition serves clients from before the Model Context Protocol (MCP) revision of 2026-07-28 and clients on that revision. The exported HTTP handler supports only the current revision.

When confirmation is enabled and a request declares no form support, each tool follows its own rule.

- Cost tools keep the `get_cost` and `confirm_cost` flow.
- `execute_sql` and `apply_migration` run without a prompt.
- `run_notebook` refuses to run a notebook with mutating cells. `delete_notebook` refuses to delete the notebook.

## How to apply

- Use `isFormCapable` to check each request. The protocol version alone cannot tell you whether the client supports forms.
- When adding a confirmation, define what the tool does without form support. Test the tool with form support and without it.

**Enforced by:** In `packages/mcp-server-supabase/`, `test/stdio.integration.ts`, `src/transports/local-http-entry.test.ts` and `src/transports/http.test.ts` check protocol support. The tool tests in `src/server.account.test.ts`, `src/server.branching.test.ts`, `src/server.database.test.ts` and `src/server.notebooks.test.ts` cover requests without forms. `src/observation-notebook.test.ts` checks `run_notebook` and `delete_notebook` without form support.

## Context

Older clients take the path without forms. Clients on the current revision can also send requests without form support. Keeping the existing cost flow lets those clients create projects.

## Alternatives

- Remove `confirm_cost` for all clients. Clients without form support could no longer create projects.
- Let notebooks run without a prompt as raw SQL does. Why it was turned down: None recorded.

## Consequences

The tools and schemas in `tools/list` can vary by request. A client that caches `tools/list` can keep a schema built for a request with other capabilities.

## References

- [Protocol support in the server and HTTP handler](https://github.com/supabase/mcp/pull/358)
- [Project cost confirmation](https://github.com/supabase/mcp/pull/391)
- [Supabase MCP guide](https://supabase.com/docs/guides/ai-tools/mcp)
