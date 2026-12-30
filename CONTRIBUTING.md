# Contributing

Before opening an issue or PR, please read this guide.

## Where to post

| I want to... | Where to post | Example |
| --- | --- | --- |
| **Report a problem** | [GitHub Issues](https://github.com/supabase/mcp/issues/new/choose) | `list_tables` fails for a schema you can access. |
| **Request a feature** | [GitHub Discussions](https://github.com/supabase/mcp/discussions/categories/ideas) | You need metadata that `list_tables` doesn't return. |
| **Share feedback** | `submit_feedback` | An error message is confusing, but you can still complete your task. |

## What we accept

We welcome reports of problems that block your work, produce incorrect results, or require significant workarounds when using the Supabase MCP server.

We don't accept issues or PRs for:

- Internal development tooling issues, unless they directly affect end users.
- The local HTTP server (`pnpm dev:http`), which is intended for development only.
- Hypothetical problems or automated scan findings without a demonstrated impact on your work.
- The deprecated `@supabase/mcp-server-postgrest` package.
- Promotion of unaffiliated products or services.

## Opening a pull request

Before starting work, comment on the issue with your proposed fix and wait for a maintainer to assign it to you. Bug reporters get the first chance to fix the issue if they volunteer.

Open your PR against `main`. In the description, put one of the following on its own line with your issue number:

- `Closes #123` if merging the PR resolves the issue.
- `Refs #123` if the PR addresses part of the issue and it should stay open.

The bot closes community PRs unless you're assigned to at least one linked issue in this repository. Once you're assigned and the issue is linked, you can ask a maintainer to reopen a closed PR.

## Using AI

You can use AI to draft issues and PRs, but you as a human are responsible for reviewing and verifying what you contribute.

## Development setup

This repo uses pnpm for package management and the active LTS version of Node.js. Node.js and pnpm versions are managed via [mise](https://mise.jdx.dev/) (see `mise.toml`).

> **Why mise?** We use mise to ensure all contributors use consistent versions of tools, reducing instances where code behaves differently on different machines. This is useful not only for managing Node.js and pnpm versions, but also binaries published outside of the npm ecosystem such as the [MCP Publisher CLI](https://modelcontextprotocol.io/registry/quickstart).

Clone the repo and run:

```bash
mise install
pnpm install
```

To run the MCP server locally over HTTP:

```bash
pnpm dev:http
```

Rebuilds and restarts on save. Flags pass through, e.g. `pnpm dev:http --api-url https://api.supabase.green`.

Example client config:

```json
{
  "mcpServers": {
    "supabase-local": {
      "type": "http",
      "url": "http://127.0.0.1:3111/mcp?project_ref=<your project ref>",
      "headers": { "Authorization": "Bearer ${SUPABASE_ACCESS_TOKEN}" }
    }
  }
}
```

The dev server supports the same [query params as the hosted endpoint](https://supabase.com/docs/guides/ai-tools/mcp#configuration-options). Set `project_ref`, `read_only`, and `features` in the HTTP URL, not through stdio CLI flags. With `--http`, the CLI exits with an error if you pass `--project-ref` or `--read-only`. The access token comes from the client's `Authorization` header on each request, unless `--http-token` is set.

Add `--oauth` to sign in with Supabase OAuth in the browser instead. The server then attaches the token to every request itself and the client config needs no `headers`. The session is saved to `~/.supabase/mcp-oauth.json`, next to the Supabase CLI's files (`SUPABASE_HOME` overrides the directory for both). Delete that file to end the local session; the tokens stay valid on the server until they expire. The sign-in callback needs port 3112 free. Without `--http-token`, `--oauth` asks clients for no secret, so it runs only on loopback with the default `Host` names and rejects requests that carry a browser `Origin`. With `--http-token`, clients send that token as the bearer and the server calls the API with the OAuth token. `--oauth` and `--access-token` can't be combined.

Secret creation is configured by default over HTTP, subject to the `functions` feature, read-only mode, and client and platform support. The production API remains the default and uses `https://supabase.com/dashboard/mcp/secrets?ref={ref}&name={name}`. Selecting `--api-url https://api.supabase.green` uses `https://supabase.green/dashboard/mcp/secrets?ref={ref}&name={name}` without an override.

The optional HTTP-only `--secret-url-template` overrides this URL. Custom API origins require an explicit template; no dashboard host is derived from them. The template must be an absolute URL containing both `{ref}` and `{name}`. An explicitly empty value is invalid, not a fallback to the default.

For a custom local API, replace the placeholders:

```bash
pnpm dev:http --api-url 'http://127.0.0.1:<port>' --secret-url-template '<absolute URL containing {ref} and {name}>'
```

In this package's local HTTP server, signed `requestState` used by cost confirmation, destructive SQL confirmation, mutating notebook run confirmation, and notebook deletion confirmation expires after 600 seconds; URL secret-collection state expires after 120 seconds. The secret tool retains a separate 600-second timestamp-based recovery window for fresh calls; this does not extend URL or token validity. Watch restarts invalidate pending state. Restart the server in your MCP client after each change.

Flags: `--http`, `--port` (default 3111), `--api-url`, `--content-api-url`, `--secret-url-template`, `--bind-address`, `--allowed-host`, `--features`, `--skip-elicitations`, `--http-token`, `--oauth`, `--version`.

The server binds `127.0.0.1` and accepts only localhost `Host` headers by default. To reach it from a container, bind another address and allow the host name the container uses. A non-loopback `--bind-address` requires `--http-token`. Clients then send that token as the bearer, and the server calls the API with `--access-token` or `SUPABASE_ACCESS_TOKEN`. `--features` and `--skip-elicitations` fix those settings for every request, and a request that sets them in the URL gets a 400.

```bash
mcp-server-supabase --http --port 0 --bind-address 0.0.0.0 --allowed-host host.docker.internal \
  --http-token "$(openssl rand -hex 32)" --access-token "$SUPABASE_ACCESS_TOKEN" \
  --features database,docs --skip-elicitations execute_sql,apply_migration
```

For this package's local HTTP server, the optional `skip_elicitations` query parameter accepts comma-separated values (`create_project`, `create_branch`, `execute_sql`, `apply_migration`, `run_notebook`, `delete_notebook`). Skipping `create_project` or `create_branch` uses legacy cost confirmation instead of elicitation; it does not bypass cost confirmation. Skipping `execute_sql` or `apply_migration` disables destructive SQL elicitation, so SQL may execute without a prompt or legacy confirmation fallback. Skipping `run_notebook` runs notebook cells without a prompt. Skipping `delete_notebook` deletes notebooks without a prompt. Notebook creation never prompts. By default, read-only notebook runs and runs without mutating database cells do not prompt; mutating runs require form elicitation and are rejected before any cell runs if the client lacks form support. Notebook deletion always requires form elicitation and is rejected if the client lacks form support. Omitting the parameter or leaving it blank preserves the configured or default eligible tools.

To try the HTTP entry from a PR without cloning, run the preview build published by pkg.pr.new:

```bash
npx https://pkg.pr.new/@supabase/mcp-server-supabase@<sha> --http
```

### Alternative: stdio

The stdio transport is available without `--http`. Configure your MCP client to run the local build directly:

```json
{
  "mcpServers": {
    "supabase": {
      "command": "node",
      "args": [
        "/path/to/supabase-mcp/packages/mcp-server-supabase/dist/cli.js",
        "--project-ref",
        "<your project ref>"
      ],
      "env": {
        "SUPABASE_ACCESS_TOKEN": "<your pat>"
      }
    }
  }
}
```

### MCP Apps views

Tools can have an interactive [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) view, built from `packages/mcp-ui` (Vite and React) into self-contained HTML that the server bundle inlines (HTML is not committed). `pnpm build` builds the views before the server and `pnpm dev:http` rebuilds them on change. Like the other workspace packages, they must be built before running the server's tests. See [`packages/mcp-ui/README.md`](packages/mcp-ui/README.md) for developing views in MCP Inspector.

MCP Apps are off by default: add `?experimental_apps=true` to the `--http` dev URL to turn them on. Clients must negotiate the modern protocol era and advertise the MCP Apps extension to access views. When `experimentalApps` is `false`, the server stops advertising views, `_meta.ui` tool metadata, and view-only tools while still serving direct `tools/call` requests from modern Apps-capable clients; the hosted HTTP handler (`createSupabaseMcpHandler`) also keeps serving direct `resources/read` requests for those clients so open views and cached tool lists can drain cleanly during rollback (direct `createSupabaseMcpServer` instances, including `pnpm dev:http`, do not register `resources` when the flag is off). Legacy-era clients never qualify, even if they forward capability metadata, because their capabilities arrive only at `initialize` and are not reliably sent on every request.

## Testing

Run the commands below from the repository root. Outside CI, the Supabase package's `vitest.setup.ts` calls `statSync` on `packages/mcp-server-supabase/.env.local` before loading it. Create that file if it is missing; an empty file is sufficient for mocked unit tests. Do not set `CI=1` to bypass this prerequisite.

```bash
pnpm test              # unit and integration suites for all three packages
pnpm test:coverage     # mcp-server-supabase, with coverage
```

For the Supabase package's unit tests:

```bash
pnpm --filter @supabase/mcp-server-supabase test:unit --run
pnpm --filter @supabase/mcp-server-supabase test:unit --run src/server.database.test.ts
pnpm --filter @supabase/mcp-server-supabase test:unit --run src/server.database.test.ts -t "composite FK"
pnpm --filter @supabase/mcp-server-supabase test:unit --run src/server
```

These select all unit tests, the database suite, its composite-FK cases, and all eight server suites, respectively. Full test and coverage runs also include integration/e2e tests: the stdio integration test needs a fresh package build, and e2e tests make real Anthropic requests using `ANTHROPIC_API_KEY`. An empty `.env.local` does not satisfy those requirements. Use existing authorized credentials, never commit them, and report missing prerequisites as blocked rather than a passing check.

### Where tests belong

Start in the existing test file closest to the behavior. Keep pure-helper tests colocated with their implementation; do not automatically add a file for each tool or case. For MCP behavior, use these suites under `packages/mcp-server-supabase/`:

| File                             | Responsibility                                                                                                                    |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `src/server.test.ts`             | Initialization, tool surface/schema contracts, feature groups, project scoping, docs and registry regressions                     |
| `src/server.account.test.ts`     | Organizations, pricing, project creation/lifecycle and project cost confirmation                                                  |
| `src/server.database.test.ts`    | SQL, migrations, tables/FKs/extensions, database permissions and destructive SQL confirmation for `execute_sql`/`apply_migration` |
| `src/server.debugging.test.ts`   | Logs, query windows and advisors                                                                                                  |
| `src/server.development.test.ts` | Project URLs and API keys                                                                                                         |
| `src/server.functions.test.ts`   | Edge functions and URL-mode secret collection                                                                                     |
| `src/server.branching.test.ts`   | Branch creation/lifecycle, listing, merge, reset, rebase and branch cost confirmation                                             |
| `src/server.storage.test.ts`     | Storage buckets and configuration                                                                                                 |
| `src/observation-*.test.ts`      | Observer lifecycle and bounded confirmation/operation facts                                                                       |
| `src/server.notebooks.test.ts`   | Notebook listing, retrieval, creation, running and notebook confirmation                                                          |

Keep project and branch cost-confirmation flows with their respective feature groups, including legacy fallback, modern elicitation, approval, token, retry and tamper cases. General server contracts, feature-surface checks and docs stay in core. HTTP transport behavior belongs in `src/transports/http.test.ts`. Keep integration/e2e tests in their existing locations and projects.

Share repeated stream setup through `test/server-harness.ts`, but keep requests, SQL and assertions explicit. Each suite resets the harness once in `beforeEach` and awaits `close` in `afterEach`, including when setup fails. `setup` connects a client without resetting state, so fixtures created before setup survive and multiple connections within one test share state. Do not use `test.concurrent` with the shared mock maps and MSW server.

For modern elicitation, use `harness.setupModern` with explicit `clientCapabilities` for form or URL mode; its default is capability-free. Use the exported `callModernTool` for manual continuation rounds: it returns raw tool or input-required results, unlike ordinary parsed `callTool`. Keep requests and continuation assertions in the suite. The same harness hooks own HTTP connections and partial-setup cleanup; do not add suite-local HTTP cleanup lists.

For ordinary healthy projects, `createProjectFixture` returns a free organization and its healthy project. Use the original factories for tests of pricing, creation/status transitions or approval behavior rather than hiding those inputs in a fixture.

This self-contained example uses the imports for a server suite under `src/`; when adding a case to an existing suite, reuse its harness and hooks:

```ts
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createProjectFixture } from '../test/mocks.js';
import { createServerHarness } from '../test/server-harness.js';

const harness = createServerHarness();

beforeEach(() => {
  harness.reset();
});

afterEach(async () => {
  await harness.close();
});

test('returns the project URL', async () => {
  const { project } = await createProjectFixture();
  const { callTool } = await harness.setup();

  const result = await callTool({
    name: 'get_project_url',
    arguments: { project_id: project.id },
  });

  expect(result).toEqual({ url: `https://${project.id}.supabase.co` });
});
```

`callTool` accepts registered tool names and parses the first text result. `setup` also returns the raw `client`: use `client.callTool` for unknown or malformed calls and other raw protocol assertions. Let the harness own connection cleanup; do not close that client separately.

### Packaging gates

`scripts/` holds checks that span more than one package and run outside the pnpm workspace. `pnpm test:packed-platform-consumer` packs `@supabase/mcp-server-supabase` together with its workspace dependency `@supabase/mcp-utils`, installs both from real tarballs with plain `npm` in a temporary project, and drives the public surface there. Workspace resolution (`workspace:`, `catalog:`, symlinked `node_modules`) cannot reach that project, which is what makes it a test of the published artifact rather than of the checkout.

Add a script here when a check needs more than one package, or needs to run from outside the workspace. Anything scoped to a single package belongs in that package's own `test` script.

## Releases

Releases are automated via [release-please](https://github.com/googleapis/release-please). It tracks commits on `main` and opens a release PR when there are releasable changes (`fix:` or `feat:`). Merging that PR:

1. Creates a GitHub release and git tag for each package
2. Publishes updated packages to npm
3. Publishes the MCP server to the [MCP registry](https://registry.modelcontextprotocol.io)

Most contributors don't need to do anything beyond merging the release PR and updating downstream apps.

If the release PR gets into a bad state, close it and manually re-run the workflow from the [Actions tab](https://github.com/supabase/mcp/actions/workflows/release.yml) → **Run workflow**. release-please will recreate the PR from scratch.

If the workflow creates GitHub releases and tags but fails before publishing to npm or the MCP registry, re-run the workflow from one of the release tags created by the failed workflow run and enable `force_publish`.

## Breaking changes

Treat `tools/list` as a public API contract.

ChatGPT snapshots MCP metadata during plugin submission. Several fields are frozen for published ChatGPT users until a new plugin version is published, including:

- Tool list, names, titles, and descriptions
- Input and output schemas
- Tool annotations
- Tool `_meta` fields
- MCP server `instructions`

See OpenAI's [Ongoing Maintenance](https://developers.openai.com/apps-sdk/deploy/submission#ongoing-maintenance) docs for a more complete overview of frozen fields.

Claude Connectors don't have this constraint, and will pick up server changes on the next connection without needing resubmission ([docs](https://claude.com/docs/connectors/building/after-publishing#update-your-mcp-server)).

**Keep breaking changes backward compatible**

Follow the [expand and contract pattern](https://martinfowler.com/bliki/ParallelChange.html) (aka Parallel Change):

- **Expand:** add new tools/fields alongside the old ones. New fields must be optional, so clients still on the frozen schema keep validating. Don't touch the optionality of existing fields.
- **Contract:** only remove the old tools/fields once the new version is published, so no frozen client can still depend on them.

**Version the break at contract, not expand**

The expand step adds things without removing anything, so it's safe to release as a normal `feat`/`fix` commit - nothing that already worked stops working. The contract step is the one that actually removes a tool/field, so that's where the real break happens: mark that commit accordingly (e.g. `feat!:` or a `BREAKING CHANGE:` footer) so the changelog and version bump reflect it, even though the wire-level (`tools/list`) change may have quietly landed one or more releases earlier at expand time.

**Deprecating a tool**

1. **Expand:** add the replacement tool, then mark the old one `hidden: true` (with a comment noting its replacement) instead of removing it right away:

   ```ts
   export const someToolDefs = {
     new_tool: { ... },
     old_tool: {
       ...,
       hidden: true, // replaced by new_tool, remove once a new ChatGPT submission has gone out
     },
   } satisfies ToolDefs;
   ```

   This drops the old tool from `tools/list` for live clients while keeping it fully callable via `tools/call`, so the frozen ChatGPT plugin keeps working.

2. **Contract:** once a new ChatGPT plugin submission has gone out, delete the old tool definition entirely.

**Update docs when the MCP surface changes**

[supabase.com/mcp](https://supabase.com/mcp) owns the canonical tool list, update it as needed for changes to tools or configuration options. [Agent skills](https://github.com/supabase/agent-skills) should generally reference MCP workflows instead of specific tool names, but double check for wording when names or behavior change.

**Update the ChatGPT plugin submission when published metadata changes**

Create a new plugin submission via the [OpenAI plugin dashboard](https://platform.openai.com/plugins). Note the submission file can contain sensitive test credentials, so prefer making updates by hand.

Server-only fixes that preserve the published contract don't need resubmission.

If a deployed change breaks the published ChatGPT contract, roll back the server change rather than waiting on review.

## Manual MCP registry publish (optional)

This is only needed if the automated publish failed or needs to be re-run manually. The MCP registry stores metadata about the server (defined in `packages/mcp-server-supabase/server.json`) — it does not host the server itself.

### Dependencies

You will need `mcp-publisher` installed. It's already pinned in `mise.toml`, so if you have mise set up just run:

```bash
mise install
```

### Steps

1. Update `server.json` with the new version by running:

   ```shell
   pnpm registry:update
   ```

2. Download the `domain-verification-key.pem` from Bitwarden and place it in `packages/mcp-server-supabase/`. This will be used to verify ownership of the `supabase.com` domain during the login process.

   > This works because of the [`.well-known/mcp-registry-auth`](https://github.com/supabase/supabase/blob/master/apps/www/public/.well-known/mcp-registry-auth) endpoint served by `supabase.com`.

3. Login to the MCP registry:

   ```shell
   pnpm registry:login
   ```

4. Publish:

   ```shell
   pnpm registry:publish
   ```
