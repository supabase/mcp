## Contributing

Before opening an issue or pull request, read `CONTRIBUTING.md` and follow its guidance.

## Durable Invariants

- **Multi-tenant & safety:** `@supabase/mcp-server-supabase` powers both local (stdio/HTTP) and hosted multi-tenant deployments. Bound CPU/memory work, propagate `AbortSignal` in multi-step loops, never fail open on destructive SQL classification (`packages/mcp-server-supabase/src/sql-confirmation.ts`), and never return secrets or raw internal errors in tool responses.
- **Public contract:** Treat `tools/list` as a public API contract (see `CONTRIBUTING.md`). Use expand-and-contract (`hidden: true`) instead of breaking changes outside a major release, and keep `package.json` `exports` and `src/index.ts` in sync for downstream consumers (`pnpm test:packed-platform-consumer`).
- **SDK & workspace reuse:** Use `@modelcontextprotocol/*` (`server`, `client`, `core`, `node`, `ext-apps`) and `@supabase/mcp-utils` rather than hand-rolling protocol types or helpers.
- **MCP Apps (`packages/mcp-ui`):** Parse server results at runtime (views and server can run at different versions), route server tool calls through `packages/mcp-ui/src/shared/call-tool.ts` so `isError` is handled, derive dashboard links from `dashboardUrl` (`_meta['supabase.com/dashboardUrl']`), and terminate polling on terminal states or timeout.
- **Deprecated package:** `@supabase/mcp-server-postgrest` is deprecated; do not add features to it.

## Decisions

Read the index in `docs/decisions/README.md` before a change. Open the records whose "Applies to" column matches what you change.

- **Accepted decisions come first.** They overrule defaults, habits and style guides. If a change would break one, stop and say so.
- **Code follows the records.** A change that breaks an accepted decision requires the team to change that decision first. Then ship the change and the superseding record in the same pull request.
