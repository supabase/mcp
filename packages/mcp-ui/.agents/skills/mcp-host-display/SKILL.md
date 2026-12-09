---
name: mcp-host-display
description: |
  Reference for how MCP Apps hosts (Claude, ChatGPT) display the views in packages/mcp-ui: display modes (inline, fullscreen, side panel), how a view declares and requests them, iframe sizing and containerDimensions, autoResize, scrolling, safe-area insets, and the rules on popovers, dropdowns, tooltips, modals and z-index. Use before adding or changing any layout, scrolling, overlay, menu, tooltip, sticky or fixed element, display-mode logic, or size reporting in a view, so the host guidance does not have to be looked up again.
---

# MCP host display rules

Each view is one HTML document that a host renders in a sandboxed iframe. The host owns the iframe's size, position and chrome. Anything a view draws outside its own box is clipped.

Last checked: 2026-12-04. Each fact is tagged **docs** (published host docs), **tested** (seen in manual testing by the team), **build** (what this repo's code does, not host behaviour) or **unverified**. Update the tag and the date when you learn more.

## Rules to follow

1. **No popovers.** Do not use dropdowns, context menus, popover panels, tooltips, modals or any floating layer. They are clipped at the iframe edge or clash with host z-index. Use segmented buttons, toggles, inline disclosure, tabs or an in-view pane. (docs, Claude)
2. **Lay out by container size, not by mode name.** Read `hostContext.containerDimensions` and re-layout on every host context change. `fullscreen` can be a narrow side panel or the whole window. (docs, Claude; tested, ChatGPT)
3. **Design from 320px wide.** The side panel can be dragged down to about 320px. Use container queries. (docs, Claude)
4. **No nested scrolling inline.** An inline view fits its content. Only a view with a fixed container height may have its own scrolling region. (docs, both hosts)
5. **Honour safe-area insets.** Apply `hostContext.safeAreaInsets` as padding on the root (the `--sb-inset-*` variables from `shared/use-host-styles.ts`). Users cannot interact with anything outside the safe area. (docs, Claude)
6. **Do not rely on view state surviving.** A host may remount the view from its HTML at any time. (docs, Claude; community reports, ChatGPT Android)
7. **Wrap long text instead of truncating it behind a tooltip.** Follows from rule 1.

## Display modes

| Topic | MCP Apps spec | Claude | ChatGPT |
| --- | --- | --- | --- |
| Modes | `inline`, `fullscreen`, `pip` | `inline`, `fullscreen` | `inline`, `fullscreen`, `pip` |
| What `fullscreen` looks like | Not specified | Side panel beside the chat, or true full screen. Both report `fullscreen`. (docs) | Side panel at least sometimes. (tested) |
| Declaring support | `appCapabilities.availableDisplayModes` at `ui/initialize`. List every supported mode. | Same list. An unknown value such as `sidebar` makes `ui/initialize` fail. No list means both modes. A list without `fullscreen` removes Claude's expand control. (docs) | Same list, plus `_meta["openai/ui"].availableDisplayModes` on the resource contents, which ChatGPT reads before loading the view. (docs) |
| Opening in fullscreen on load | No mechanism | `_meta.ui.preferredDisplayMode: "fullscreen"` on the `ui://` resource content item. Claude-only, not in the spec, location may change. Claude tries once to open the side panel. (docs) | When `inline` is not declared, ChatGPT opens the view in fullscreen with no request from the view. (tested) |
| Request from the view | `ui/request-display-mode` (`app.requestDisplayMode({ mode })`). The result is the mode actually set and can differ from the request. | Refused without a recent click or key press inside the view. The call resolves with the unchanged mode; it does not reject. Do not cancel `mousedown` on the button. (docs) | Supported. No gesture rule documented. Not needed to open in fullscreen on load. (docs, tested) |
| Fullscreen-only views | Allowed | A card shows in the conversation and Claude tries to open the panel. The view can stop behind the card. (docs) | Opens straight into fullscreen. (docs, tested) |

Claude does not auto-open the side panel when the panel shows something else, when the user closed it earlier in the conversation, when the window is too narrow, or when the view does not declare `fullscreen`. The side panel is not available in every organisation or conversation.

Always check `hostContext.availableDisplayModes` before requesting a mode, and read the returned mode.

## Sizing

- `containerDimensions` gives each axis as fixed (`height`, `width`: host controls the size, view fills it) or flexible (`maxHeight`, `maxWidth`: view controls the size up to the cap). (docs, spec)
- Claude inline: `width` and `maxHeight`. Claude fullscreen: `width` and `height`, once Claude has measured the container. (docs)
- ChatGPT fullscreen sizing is undocumented beyond a `maxHeight` global and `notifyIntrinsicHeight`. (unverified)
- The side panel opens at about half the chat width, 320px minimum, and the user can drag it. (docs, Claude)
- The ext-apps SDK's `autoResize` is on by default. On every resize it sets `html` to `max-content` height, measures, and sends `ui/notifications/size-changed`. For flexible dimensions the host must resize the iframe to match. What a host does with these reports when the height is fixed is unverified.
- In a fixed-height container, size the root to the viewport and scroll one inner region. If the iframe has grown to content height (`window.innerHeight` larger than `containerDimensions.height`), nothing scrolls and an `IntersectionObserver` sentinel is always visible.

## Chrome and safe areas

- Claude draws close and full-screen buttons in its own title bar. The view provides its own expand button while inline. (docs)
- In ChatGPT fullscreen and on Claude mobile, the composer overlays the bottom of the view. (docs)
- In Claude's side panel there is an inset on the edge next to the conversation. (docs)
- On Claude web and desktop the composer can overlay the bottom of an inline view. (docs)
- Remove the root border radius in fullscreen so content reaches the edges. (docs, ext-apps patterns)

## State

- Claude: "When your app loads again, it starts from your HTML". Store anything that must survive on the server. (docs)
- ChatGPT Android is reported to remount the view when it returns from fullscreen to inline. (community report, unverified)
- The spec lists state persistence as a future feature.

## Rollout facts for ChatGPT

- ChatGPT caches UI resources for about one to two hours and freezes tool definitions until its next scan, about a day. A new view can briefly run against an old tool list, and the reverse. (internal ADR)

## What this repo's build does

These are the choices the `show-issues` fullscreen work made in code, tagged **build**. They say what the view and server do, not what a host does with it. The host spike has not been run, so every host behaviour above keeps its tag, and the spike questions at the end are still open.

- **Declaring modes.** The view's HTML carries `<meta name="supabase-display-modes" content="inline">`. With `openaiPluginExtensions` on, the server rewrites it to `fullscreen inline` at `resources/read`, and also sets `_meta["openai/ui"].availableDisplayModes: ["fullscreen", "inline"]` and `_meta.ui.preferredDisplayMode: "fullscreen"` on the resource content item. The view reads the marker before it connects (`declaredDisplayModes` in `shared/use-display-mode.ts`) and declares `['fullscreen', 'inline']` or `['inline']`, nothing else. A missing or malformed marker means inline only. Other views stay inline. (build)
- **No request on load.** The view calls `requestDisplayMode` only from its expand button. The button shows while the view is inline, declared `fullscreen`, and `hostContext.availableDisplayModes` lists `fullscreen`. The view reads the mode from the answer, and follows `hostContext.displayMode` once the host reports a change. (build)
- **Fit or fill.** The layout follows `containerDimensions`, not the mode name: `fill` once it has a numeric `height`, or a numeric `maxHeight` in fullscreen (ChatGPT's cap), `fit` otherwise, including fullscreen before the host has measured and inline under a cap. Fit is the inline view with its pager. Fill sizes the root to the viewport, or under a cap to the cap, scrolls the list only, pins the selection bar, and appends pages with a "Load more" button. (build)
- **Size reports stop in fill.** The view sets `autoResize: false` and starts the SDK's size reports itself only in fit layout. In fill they stop, so a report of the list's height can't grow a fixed-height iframe, and they start again back in fit. Under a fullscreen cap the view sends the cap itself as its height, and again when the cap changes. A view that opens with a fixed height never reports. Whether a host honours reports in fullscreen is still unverified. (build)
- **Telemetry by source.** A mode change made by the expand button is recorded as `source: expand_button`, one the host makes by itself (on load too) as `host`, each change once, and an expand answered with the unchanged mode as declined. See the telemetry section of `packages/mcp-ui/README.md`. (build)
- **Local checks.** MCP Inspector 2.15 offers `inline` and `fullscreen`, answers `ui/request-display-mode`, and reports the frame's measured `width` and `height`, so the view can lay out as fill there even inline. That was read from its bundle, not documented. It is no guide to how Claude or ChatGPT present fullscreen. (build, unverified for other Inspector versions)

## Open spike questions

Unverified until the spike runs in each host. Move each answer into the tables above with its tag.

- Claude side panel and full screen: is `containerDimensions.height` fixed, and does the iframe keep that height when the view stops size reports?
- ChatGPT fullscreen: is the iframe height fixed, capped by `maxHeight`, or grown to content?
- ChatGPT: does it honour `ui/request-display-mode` and report `containerDimensions` over the MCP Apps bridge, or only through `window.openai`?
- ChatGPT: with both lists set to `['fullscreen', 'inline']`, which mode does it open in, does list order matter, and what does it show in an organisation without the side panel?
- Both hosts: what are the `safeAreaInsets` in fullscreen on web, desktop and mobile, and does host chrome overlap the top of the view?
- Both hosts: does the view instance survive inline to fullscreen to inline?
- Claude: is the side panel available in our organisation's workspaces, or does a request go to true full screen?
- ChatGPT: can a view call an app-only tool that was added after the plugin's last scan?

## Sources

- MCP Apps specification: https://raw.githubusercontent.com/modelcontextprotocol/ext-apps/main/specification/draft/apps.mdx
- ext-apps patterns: https://raw.githubusercontent.com/modelcontextprotocol/ext-apps/main/docs/patterns.md
- ext-apps `App` source: https://raw.githubusercontent.com/modelcontextprotocol/ext-apps/main/src/app.ts
- Claude display modes: https://claude.com/docs/connectors/building/mcp-apps/display-modes.md
- Claude design guidelines: https://claude.com/docs/connectors/building/mcp-apps/design-guidelines.md
- OpenAI Apps SDK reference: https://developers.openai.com/apps-sdk/reference
- OpenAI UI guidelines: https://developers.openai.com/apps-sdk/concepts/ui-guidelines
- OpenAI ChatGPT UI build guide: https://developers.openai.com/apps-sdk/build/chatgpt-ui
