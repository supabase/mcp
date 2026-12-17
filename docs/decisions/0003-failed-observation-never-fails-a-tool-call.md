---
status: proposed
date: 2026-10-14
applies-to: packages/mcp-utils/src/observation.ts, packages/mcp-utils/src/server.ts, packages/mcp-server-supabase/src/observation.ts, packages/mcp-server-supabase/src/tools/confirmation.ts
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/427
---

# A failed observation never fails a tool call

## Decision

A failure while observing a tool call must leave its result or original error unchanged. Synchronous work in an observer or tool classifier can still block the request.

## How to apply

- Skip observation work when the host supplies no observer.
- Keep failures in the observer factory and its `record` and `end` callbacks separate from the tool call.
- Do not wait for those callbacks, retry them or log their failures.
- If `classifyTool` throws, use the `other` category.

**Enforced by:** `packages/mcp-utils/src/server-observation.test.ts` checks that observation failures preserve results. Run `pnpm test` locally. The CI workflow does not run the `mcp-utils` tests today. `packages/mcp-server-supabase/src/tools/confirmation-observation.test.ts` checks that the original operation error survives.

## Context

A host can measure attempts, outcomes and durations without collecting request payloads. An observation describes a handler attempt. It cannot tell the host whether the client received the result or the backend committed a change.

## Alternatives

None recorded.

## Consequences

The package gives the host no notice when a `record` or `end` callback fails. If the observer factory returns a promise, the request runs without observation.

Tools still build their own observation data. If a tool throws while building that data, the call fails like any other tool error.

## References

- [Request observations](https://github.com/supabase/mcp/pull/427)
- [Cost observations](https://github.com/supabase/mcp/pull/428)
