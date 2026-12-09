# @supabase/mcp-ui

[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) views for the Supabase MCP server. Private: never published, only built.

Each view is a small React app under `src/views/<name>/`. `pnpm build` turns each one into a single self-contained HTML file, `dist/src/views/<name>/index.html` (imported as `@supabase/mcp-ui/<name>.html`), with all JS and CSS inlined by [`vite-plugin-singlefile`](https://github.com/richardtallent/vite-plugin-singlefile) (the setup the official MCP Apps examples use). `dist/` is gitignored.

`@supabase/mcp-server-supabase` imports those files as strings at build time (tsup's text loader) and serves them as `ui://supabase/<name>` resources. Hosts that support MCP Apps (Claude, ChatGPT, VS Code, MCP Inspector, …) render the view in a sandboxed iframe when the linked tool is called. Other clients just get the tool's normal text result.

Views talk to the host with the official SDK, [`@modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps) (`useApp`, `useHostStyles`, `app.callServerTool`, …).

## Views

| View | Tool | What it shows |
| --- | --- | --- |
| `create-project` | `create_project` | The new project's card, kept live while it sets up |
| `create-branch` | `create_branch` | The same card for a branch |
| `show-issues` | `show_issues` | A project's issues to select and hand to the assistant with "Review selected issues (N)": five to a page inline, and in fullscreen one scrolling list with category filters and each issue's detail |

`show-issues` is split into layers, each knowing only the one below it: `issues-schema.ts` and `issues-client.ts` read the server's results (never cast: the view and the server can be different versions), `issues-list.ts`, `category-lists.ts`, `issue-detail.ts`, `selection.ts`, `handoff.ts` and `prompts.ts` hold the logic without React, `use-issues.ts` runs it and is the only place that calls the host or catches errors, and the components (`IssuesList`, `IssueRow`, `SeverityIndicator`, `Pager`, `LoadMore`, `CategoryFilter`, `IssueDetail`, `SelectionBar`) only draw props. It reads its first page from the result's `_meta`, pages further with `app_paginate_issues` and reads one issue in full with `app_get_issue`. The mock API's `show-issues:*` scenarios cover many issues, none, a category that can't be read, a page that fails, and enough issues for the fullscreen layout.

#### Display modes

The view declares `fullscreen` as well as `inline` only when the server allows it: with `openaiPluginExtensions` on (the HTTP query parameter `openai_plugin_extensions=true`), the server writes `fullscreen inline` into the view's `<meta name="supabase-display-modes">` at `resources/read`, and `useMcpView` declares what that marker lists (`declaredDisplayModes` in `src/shared/use-display-mode.ts`). The server also sets the resource's `openai/ui` modes and Claude's `preferredDisplayMode`, so the host decides whether to open the view in fullscreen. The view never asks on load. While it is inline and the host offers fullscreen, an expand button in the header asks once per click.

The layout follows the container, not the mode name (`layoutOf`): **fit** while the host lets the view set its own height, which is today's inline view (under a cap too), five to a page with a pager, and **fill** once the host fixes `containerDimensions.height`, or caps it in fullscreen (ChatGPT's `maxHeight`), in which case the view takes the cap as its height. Fill shows one scrolling list that "Load more" appends to, a category filter (All, Security, Performance, Health, with counts) whose lists are cached for the life of the view, and a details button on each row that opens the issue's description, docs link and affected objects in a pane beside or over the list. Fit has no filter, so it always shows the category the view opened with, and its heading names that category ("Security issues"; "Issues" for all of them). Going back to fit returns to that category, so fill then starts on it too, and unselects any issue of another category, which fit could not show. The view stops reporting its size in fill, so it can't grow the iframe to the whole list; under a cap it reports the cap instead. The affected objects are shown in the view only: never in model context or telemetry.

Each tool call mounts a new view, and the older copies stay live further up the chat. `src/shared/use-supersession.ts` retires them. Each view has a key: the view's name plus the project ref, so only views of the same kind and project retire each other. Where the host names the conversation (`conversation_scope` in the view data, from ChatGPT's `openai/session`), the key includes it too, so views retire only within one conversation; other hosts already give each conversation its own channel. Each key has its own `BroadcastChannel`, `supabase-mcp-views:` plus the SHA-256 of `[view, ref, scope]` as JSON, so the raw ref and scope never reach a channel, and only a party that knows the key can join it. The view joins once the hash is ready; without `crypto.subtle`, it takes no part. On it, the view posts a stamp from its tool result, `{ at, id }` with `at` from the server's clock. A view that hears a newer stamp retires; one that hears an older stamp answers, so an old view that mounts late still learns it is old. A view opts in by passing its key, its stamp and what to do once a newer view has opened. A retired `show-issues` view shows only a notice that points to the newer view, clears what it shared with the model and disables its view tool.

### View tools

A view gives the tools the model can call to `useMcpView`'s `tools`: a function that returns each tool's name, description, handler and, once it should be hidden, `disabled`. `useMcpView` registers them once, before the view connects so the handshake declares them, and calls the function again after every render, so a call runs the latest handler and a tool stays disabled once a render disables it. Underneath, `registerViewTool` from `src/shared/view-tools.ts` registers each one with `app.registerTool`, which also mirrors it to WebMCP (`document.modelContext`) where the browser has it, and removes the mirror when the tool is disabled or the app closes. View tools are in the draft MCP Apps spec, so no view should depend on one.

`show-issues` registers `refresh_issues_view`. It reloads the list as Refresh does and returns one line, such as "Issues reloaded: 21 issues, was 23." It has no `app_` prefix: that marks a server tool only the view calls, and a view tool is the opposite, a tool the model calls.

### Telemetry

Off unless the embedder passes `appsTelemetry: { posthogHost, posthogKey }` to `createSupabaseMcpServer` (the CLI reads `SUPABASE_MCP_POSTHOG_KEY` and `SUPABASE_MCP_POSTHOG_HOST`, both required; the library never reads the environment). The key is a PostHog project key, which is public and can only write events. Telemetry stays off unless the key starts with `phc_` (a project key; anything else, such as a personal API key, is rejected) and the host is a bare `https:` origin (no credentials, path, query or fragment). The server then sends the config in each view tool result's `_meta['supabase.com/telemetry']`, next to the view instance ID, and adds the host to the views' CSP `connectDomains`, which is otherwise empty.

`src/shared/telemetry.ts` sends events straight to PostHog's capture endpoint with `fetch`, fire-and-forget: a failure never reaches the view. Each event is keyed on the server-minted view instance ID (so it joins the server's logs), creates no person profile, skips GeoIP, and carries the view, the host (`claude`, `chatgpt` or `other`, plus its reported name and version) and only the properties its schema declares.

Each event has a Zod schema of its own properties, and the property types come from it. The general events, which `useMcpView` sends for every view, are `generalEvents` in `src/shared/telemetry.ts`. A view declares its own next to its code, as `show-issues` does in `src/views/show-issues/telemetry.ts`, and passes them to `useMcpView` as `events`; its `track` then accepts those and the general ones, each checked against its own schema, and no other view's. To add an event, add its schema to the view's events, or to `generalEvents` if every view sends it.

| Event | Properties |
| --- | --- |
| `mcp_app_view_mounted` | `display_mode`. Once per view instance |
| `mcp_app_display_mode_changed` | `from`, `to` (`inline`, `fullscreen` or `pip`) and `source`: `expand_button` when the view's button asked, `host` when the host changed it by itself, including on load (Claude's `preferredDisplayMode`). Once per change: when the host both answers the button and reports the new mode, only the first is counted. Not sent for the mode the view opens in, which is on `mcp_app_view_mounted` |
| `mcp_app_display_mode_declined` | None of its own. The expand button's request came back with the mode unchanged |
| `mcp_app_link_requested` | `destination`: `studio`, `docs` or `other`, never the URL, and `display_mode`. Sent on the click (intent), not once the host opens the link |

The issues view's own:

| Event | Properties |
| --- | --- |
| `mcp_app_filter_changed` | `type` (`all`, `security`, `performance` or `health`) and `cached`: `true` when the category's list was loaded already and no request was sent |
| `mcp_app_issue_detail_opened` | the issue's lint name (`<redacted>` unless a known Supabase lint), category and severity. Every open, a re-open from the cache too. Never the affected objects |
| `mcp_app_issue_selected` | the issue's lint name (`<redacted>` unless a known Supabase lint), category, severity and affected count, whether it is now selected, the selection size, `display_mode` |
| `mcp_app_followup_sent` | `action`, `outcome` (`sent`, `refused` or `invalid`), the number of issues and their lint names (others than known Supabase lints as one `<redacted>`), and `display_mode` when it was sent |
| `mcp_app_view_refreshed` | `trigger` (`user` for Refresh, `agent` for `refresh_issues_view`), `outcome` once the reload settles, and `display_mode` when it started. Paging sends nothing |

`display_mode` is the mode the host last reported or answered the expand button with, as of the user's action; it is left out until the host reports one. Each property sends only a value its schema parses, and one it doesn't (a host's or server's the view doesn't know) is left out. No prompt, SQL, object, table or schema name, issue title, description or detail, project ref or URL is sent. `useMcpView`'s `track` is a no-op without the config or a view instance ID, so a change of display mode before the tool result arrives is not sent; the mount event then carries the new mode.

## Develop a view

Views render in [MCP Inspector](https://github.com/modelcontextprotocol/inspector), a full MCP Apps host. From the repo root, in two terminals:

```bash
pnpm dev:http                              # rebuilds views and restarts the server on change
SUPABASE_ACCESS_TOKEN=<your pat> pnpm inspector
```

`pnpm inspector` opens the web UI already pointed at the dev server with `?experimental_apps=true`, your token and the modern protocol, since views are only shown to modern-era clients that advertise MCP Apps. Connect, then open the Apps tab. Inspector caches view HTML per connection, so reconnect after a change.

### Visually test scenarios with the mock API

To see a view's progress, failure and timeout states without a Supabase account, run the mock Management API, the dev server pointed at it, and Inspector together with one command from the repo root:

```bash
pnpm dev:mock   # Ctrl-C stops all three; MOCK_API_PORT / MOCK_TOKEN override the defaults, extra args go to dev:http
MCP_QUERY='project_ref=abcdefghijklmnopqrst' pnpm dev:mock   # extra query params for the MCP URL Inspector connects to
```

Or run them yourself in three terminals:

```bash
pnpm mock-api                              # fake Management API on http://localhost:4010
pnpm dev:http --api-url http://localhost:4010 --secret-url-template 'http://localhost:4010/mcp/secrets?ref={ref}&name={name}'
SUPABASE_ACCESS_TOKEN=mock pnpm inspector  # any bearer token works with the mock
```

`pnpm inspector` targets the `pnpm dev:http` server on `127.0.0.1:3111`, and `dev:http` forwards the extra flags to the server, so Inspector connects the same way as against the real API. Switch scenarios at runtime, then call the tool again:

```bash
curl -X POST localhost:4010/__scenario -d '{"name":"create-project:init-failed"}'
```

The scenario list and other endpoints are in [`packages/mcp-server-supabase/dev/README.md`](../mcp-server-supabase/dev/README.md).

## Styling

Views are themed by the host first. `useHostStyles` applies the host's theme and MCP Apps style variables (`--color-text-primary`, `--font-sans`, `--border-radius-md`, …), and rules read the font, radius and border-width variables directly. Colours go through Studio's semantic tokens (`--sb-color-foreground`, `--sb-color-border`, …), which a bridge in `src/shared/base.css` maps from the host's colour variables, so components can move into Studio unchanged. Every variable has a fallback there, taken from the Supabase design system, which applies only when the host omits it. Dark mode is `light-dark()` in those fallbacks, following the host's theme.

The CSS is plain, in cascade layers, `@layer base, native, components, view, utilities`: tokens and root styles, bare elements, shared components, a view's own overrides (in its `view.css`), then the few rules that must win over everything (`.sr-only`). `base.css` holds `base`, `native` and `utilities`, and every view imports it first. Each shared component keeps its `components` rules in its own file (`src/shared/badge.css`) and imports it, so a view only ships the CSS of the components it imports. Vite keeps CSS imports as side effects, so importing a component ships its CSS even if the view never renders it. Each layer has a specificity cap, and anything past it goes in `:where()`, so later layers always win without heavier selectors or `!important`. Components use one class per element, with parts as `data-slot` and state as `data-state` or `data-tone`. A component's custom properties are namespaced after its file (`--sb-component-project-card-*` in `project-card.css`); reading another component's property needs a `var()` fallback, because a view may ship one file without the other.

The full rules are in [`.agents/skills/mcp-ui-css/SKILL.md`](.agents/skills/mcp-ui-css/SKILL.md). `pnpm lint:css` checks them (it also runs before `pnpm build`).

## Add a view

1. Create `src/views/<name>/index.html` and its React entry. `pnpm build` picks up every folder in `src/views/`. If the view needs CSS of its own, add `src/views/<name>/view.css` (see [Styling](#styling)).
2. In `packages/mcp-server-supabase/src/resources/app-resources.ts`, import `@supabase/mcp-ui/<name>.html` and register it as a resource.
3. Link the tool to it with `_meta: { ui: { resourceUri } }` in its definition.

A server tool that only a view calls is named with an `app_` prefix (`app_paginate_issues`) and sets `_meta: { ui: { visibility: ['app'] } }`, so the host lets the view call it but does not give it to the model.

Keep views small. The whole HTML is sent on every `resources/read`, so prefer system fonts and SVG icons, and avoid heavy dependencies unless a view really needs them.
