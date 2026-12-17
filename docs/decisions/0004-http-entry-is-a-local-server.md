---
status: proposed
date: 2026-09-07
applies-to: packages/mcp-server-supabase/src/cli.ts, packages/mcp-server-supabase/src/transports/local-http-entry.ts, scripts/dev-http.mjs, package.json, CONTRIBUTING.md
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/401
---

# The `--http` entry is a local server, and services mount the handler

## Decision

Use `mcp-server-supabase --http` for local development and local test harnesses. Do not use it to host the server for other people. A service that serves the tools mounts `createSupabaseMcpHandler`.

## How to apply

- Keep the local server instructions under "Development setup" in [CONTRIBUTING.md](../../CONTRIBUTING.md).
- Bind to the loopback address `127.0.0.1` by default.
- Require `--http-token` for a non-loopback address.

**Enforced by:** Nothing checks where people use the server. `packages/mcp-server-supabase/src/transports/local-http-entry.test.ts` checks local defaults and startup options.

## Context

When we added the local HTTP entry, the stdio server could not show confirmation forms. It needed an access token in the client configuration.

Later, the public `supabase/evals` project needed a client in a container to reach the local HTTP server. The client could not reach the server on its default loopback address.

## Alternatives

- Scope of the local server. None recorded.
- Run a gateway in front of the server for containers. Startup flags let the test harness start the server directly.

## Consequences

The local server keeps signing keys in memory. A restart invalidates pending confirmations.

## References

- [Local HTTP entry](https://github.com/supabase/mcp/pull/401)
- [Startup flags for container clients](https://github.com/supabase/mcp/pull/680)
