# Review Instructions (`supabase/mcp`)

*Supplements `AGENTS.md` / `CLAUDE.md` and `CONTRIBUTING.md` with review-only checks.*

## Calibration & Signal-to-Noise

- **Quiet on clean PRs:** If there are no concrete bugs, safety regressions, or contract issues, post no inline comments.
- **Cap nits at 3.** Never block on style, formatting, or naming nitpicks.
- **Evidence required:** Cite exact `file:line` and trace the actual call path. Do not speculate from the diff alone.
- **Respect ownership:** For UI/CSS design choices in `packages/mcp-ui`, frame feedback as lightweight suggestions — focus on MCP Apps protocol correctness, tool calls, and maintainability, not visual design.

## Always Check

### 1. Security, Safety Gates & Multi-Tenant Readiness

- **Hosted multi-tenant impact:** `@supabase/mcp-server-supabase` powers both local CLI/stdio (`packages/mcp-server-supabase/src/cli.ts`) and hosted multi-tenant deployments. Flag unbounded CPU/memory work, synchronous heavy parsing without input size caps, missing `AbortSignal` checks across multi-step loops, or fail-open fallbacks (for example, `withFallback` in `packages/mcp-server-supabase/src/sql-confirmation.ts` falling back to `regexClassifier` on `'timeout'`, `'oversized'`, or `'crashed'` instead of only `'unavailable'`).
- **Destructive SQL & confirmation gates:** In `packages/mcp-server-supabase/src/tools/destructive-sql.ts`, `sql-lexer.ts`, `confirmation.ts`, and `database-operation-tools.ts`, flag any bypass around comment stripping inside string literals, dollar-quoted strings/identifiers, CTEs, `DO $$`, or `SET TRANSACTION READ WRITE`. Never weaken confirmation/elicitation guards (including declined, cancelled, or expired `requestState` checks via `checkConfirmationState` and `stopExpiredState`).
- **Secrets:** Secrets and raw internal stack/transport errors must never enter tool responses or model context (see `packages/mcp-server-supabase/src/tools/secret-tools.ts`).

### 2. MCP Protocol, SDK & Public Surface Contracts

- **No breaking changes outside a major version:** Treat `tools/list` as a public API contract (frozen for published ChatGPT plugins; see `CONTRIBUTING.md`). Flag removed/renamed MCP tools, removed input parameters, or narrowed schemas unless following expand-and-contract (`hidden: true`) or explicitly marked as breaking.
- **Official SDK & reuse first:** Flag hand-rolled protocol types, literal unions, or duplicated helpers when `@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `@modelcontextprotocol/core`, `@modelcontextprotocol/node`, `@modelcontextprotocol/ext-apps`, or `@supabase/mcp-utils` already export them.
- **MCP Apps (`packages/mcp-ui`):** Flag `app.callServerTool` / result parsing that ignores `CallToolResult.isError` (prefer shared `callTool` in `packages/mcp-ui/src/shared/call-tool.ts`), hardcoded `supabase.com/dashboard` URLs (must derive from `dashboardUrl` / `_meta['supabase.com/dashboardUrl']` via `DASHBOARD_URL_META_KEY`), polling loops without terminal-state termination and timeout (`useCreationStatus` / `isFinal`), or unchecked type casts on server payloads (views and server can be different versions).
- **Downstream export parity:** When adding a tool, schema, option, or error type in `packages/mcp-server-supabase`, check `src/index.ts` and `package.json` `exports` (`.`, `./platform`, `./platform/api`, `./sql-confirmation`) for downstream consumers, update `scripts/test-packed-platform-consumer.mjs` when public exports change, and note if downstream hosted or self-hosted deployments need a follow-up update.

### 3. Context Bloat, Tool Descriptions & Evidence

- **Token efficiency:** Flag adding 1-tool-per-endpoint bloat or repeating bulky static URLs/boilerplate inside per-item tool responses.
- **Tool description accuracy:** Verify claims in tool descriptions match actual runtime behavior. Note that any change to `tools/list` metadata (names, titles, descriptions, input/output schemas, annotations, `_meta`, `instructions`) requires a ChatGPT connector resubmission on release.
- **New tools:** Flag new MCP tools that do not reference a linked issue or evaluation verifying tool selection and behavior.

### 4. Mutation-Resistant Tests (Top Blind Spot)

- Apply a mental mutation test to every new or edited test: *"If I delete or flip the production line, swap two branches, or remove a guard, does this test still pass?"*
- Flag identical fixture values that hide swapped fields, weak substring assertions where structured fields exist, or edits that silently stop an existing test from exercising a security/confirmation guard.

## Do Not Report

- Generated Management API OpenAPI types (`packages/mcp-server-supabase/src/management-api/types.ts`, `packages/mcp-server-supabase/src/management-api-v2/types.ts`) or lockfile diffs (`pnpm-lock.yaml`, `mise.lock`).
- Formatting, import ordering, CSS rules, or type errors already enforced by Biome (`biome ci .`), `pnpm lint:css`, or `tsc` in CI.
- Visual/aesthetic styling opinions in `packages/mcp-ui`.
- Deprecated `@supabase/mcp-server-postgrest` unless a PR explicitly modifies it.
- Repeating inline comments in the summary.
