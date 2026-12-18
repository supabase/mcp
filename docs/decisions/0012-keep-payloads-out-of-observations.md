---
status: proposed
date: 2026-10-14
applies-to: packages/mcp-utils/src/observation.ts, packages/mcp-server-supabase/src/observation.ts, packages/mcp-server-supabase/src/tools/
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/427
---

# Keep payloads out of MCP observations

## Decision

MCP tools report a small set of facts about each attempt. The host chooses whether to collect those facts and where to send them.

## How to apply

Use fixed labels and measurements such as duration. For a cost prompt, report whether the user accepted or declined. Leave out tool arguments, results, request state, and raw errors. Group unknown tool names under `other`.

**Enforced by:** `packages/mcp-utils/src/server-observation.test.ts` checks what the observer receives. `packages/mcp-server-supabase/src/observation-confirmation.test.ts` checks the facts for each cost prompt outcome.

## Context

A host needs to count prompts and measure how long calls take. Neither metric needs the user's input.

## Alternatives

Passing the full request to the observer would expose user input to each collector.

## Consequences

A host cannot replay a call from these facts. Anyone who adds a new fact must check what it reveals. The observer does not strip private data from custom facts.

## References

- [Request observations and the host's role](https://github.com/supabase/mcp/pull/427)
- [Facts for project and branch costs](https://github.com/supabase/mcp/pull/428)
- [A failed observation never fails a tool call](0003-failed-observation-never-fails-a-tool-call.md)
