---
status: proposed
date: 2026-12-02
applies-to: packages/mcp-server-supabase/src/sql-confirmation.ts, packages/mcp-server-supabase/src/sql-classification-failure.ts, packages/mcp-server-supabase/src/tools/
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/582
---

# The destructive SQL check decides when to ask, and it fails closed

## Decision

The check only decides whether to ask the user to confirm. It never validates SQL or rejects it as invalid. For a request that reaches the check, only a result of "no confirmation needed" skips the prompt. A request that declares no form support does not reach the check. See [One tool definition serves both protocol eras](0005-one-tool-definition-serves-both-protocol-eras.md).

## How to apply

- Ask for confirmation when the classifier gives a reason. For `oversized`, explain that the SQL was too large to check.
- By default, `withFallback` uses the fallback only when the primary reports `unavailable` or throws its "unavailable" error. The fallback's result is final.
- Other failures pass through. If the final result is `unavailable`, `timeout`, `crashed` or invalid, fail the call without running the SQL. Do the same for any exception that reaches the tool.

**Enforced by:** `packages/mcp-server-supabase/src/sql-confirmation.test.ts` checks the fallback rules. `packages/mcp-server-supabase/src/tools/destructive-sql.test.ts` checks detection. `packages/mcp-server-supabase/src/server.database.test.ts` checks prompts. No tool test covers classifier failure yet.

## Context

The regular expression (regex) check gave tools only a yes or no. We wanted to try a SQL parser, too. The contract gives tools three answers: "no prompt needed", "ask with a reason" or "could not check".

## Alternatives

- Add a parser in the first pull request. We deferred it to a follow-up.
- Add more special cases to the regex. Each exception makes the fallback more fragile.
- Fall back by default after a timeout or crash. The review rules flag this because it could let SQL run after a failed check.

## Consequences

At the date of this record, `execute_sql` and `apply_migration` call the regular expression check directly. No tool passes its SQL through a classifier yet.

The [public docs](https://supabase.com/docs/guides/ai-tools/mcp) warn that the check can miss destructive operations.

The package exports `./sql-confirmation` as part of its public API.

## References

- [Destructive SQL confirmation](https://github.com/supabase/mcp/pull/408)
- [Classifier contract](https://github.com/supabase/mcp/pull/582)
- [Discussion on keeping the regex small](https://github.com/supabase/mcp/issues/532)
