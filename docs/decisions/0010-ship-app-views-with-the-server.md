---
status: proposed
date: 2026-11-17
applies-to: packages/mcp-ui/, packages/mcp-server-supabase/src/resources/app-resources.ts
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: https://github.com/supabase/mcp/pull/551
---

# Ship MCP Apps views with the server

## Decision

Build each view as one self-contained HTML file. The server package includes the file and serves it as a `ui://` resource.

## How to apply

Build the view in `packages/mcp-ui`. Import its HTML in `app-resources.ts`. Keep the build tooling for views (Vite and its config) in the UI package.

**Enforced by:** `packages/mcp-server-supabase/src/server.apps.test.ts` checks that the server returns self-contained HTML.

## Context

A view depends on the shape of its tool's result. We wanted to change both together and let local servers serve views without fetching them from a website.

## Alternatives

Publish the HTML to a content delivery network. That would let us update a view on its own, but we would need a separate way to publish each version and match it to the right server.

## Consequences

Each view adds to the size of the server package. Even a change to the layout needs a new server build.

## References

- [How the server builds and serves views](https://github.com/supabase/mcp/pull/551)
