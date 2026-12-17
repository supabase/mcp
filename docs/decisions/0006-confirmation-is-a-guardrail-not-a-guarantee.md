---
status: proposed
date: 2026-09-17
applies-to: SECURITY.md, CONTRIBUTING.md, packages/mcp-server-supabase/src/tools/
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/408
---

# A confirmation is a guardrail, not a guarantee

## Decision

A confirmation makes it more likely that a person sees a risky action before it runs. It provides neither a security boundary nor proof that a person approved the action. Permissions come from the access token.

## How to apply

- Say a tool "may" require confirmation. Never promise a prompt.
- Never rely on a confirmation to authorize an action.
- Keep the [public docs](https://supabase.com/docs/guides/ai-tools/mcp) and this repository's [`SECURITY.md`](../../SECURITY.md) in line with this record.

**Enforced by:** Nothing yet. The review rules ask reviewers to check that tool descriptions match runtime behavior.

## Context

The public docs explain that a client can answer a prompt without involving a person. The repository's security policy describes the cost confirmation step as an awareness aid.

## Alternatives

- Use an allowlist of tools with confirmations instead of a deny-list. Users might miss that they had opted out of confirmations for other tools.
- Use tokens that skip confirmations. Why it was turned down: None recorded.
- Treat confirmation as a security boundary. Why it was turned down: None recorded.

## Consequences

Users still need to review tool calls in their client. The SQL check can miss destructive operations, so users should review the SQL before running it.

## References

- [Supabase MCP guide](https://supabase.com/docs/guides/ai-tools/mcp)
- [Security policy](../../SECURITY.md)
- [Destructive SQL confirmation](https://github.com/supabase/mcp/pull/408)
