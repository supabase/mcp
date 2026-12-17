---
status: proposed
date: 2026-11-17
applies-to: packages/mcp-server-supabase/src/tools/, packages/mcp-server-supabase/src/apps/, packages/mcp-ui/
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/568
---

# Keep data reads separate from opening a view

## Decision

When an agent can read data on its own or show it to a user, give those jobs separate tools. Reading the data should not open a view.

## How to apply

Follow the split between `get_issues` and `show_issues`. The first gives the model the findings. The second sends the list to the view in the result's `_meta` and gives the model a short summary. The user can then pick which issues to discuss.

**Enforced by:** `packages/mcp-server-supabase/src/server.issues-view.test.ts` checks what the model and the view each receive from `show_issues`.

## Context

An agent can make several reads to answer one question. A user who wants to browse the results may only want help with one of them.

## Alternatives

Open a view on every read. That would fill the chat with intermediate results. Using the model's data tool to fill the view would also put the full list in the model's context.

## Consequences

The agent has to choose between two tools. Users can browse a list without sending every item to the model.

## References

- [Remove the views from routine list calls](https://github.com/supabase/mcp/pull/568)
- [Add a separate view for project issues](https://github.com/supabase/mcp/pull/636)
