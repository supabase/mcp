# Decisions

We keep short records of what we have settled for the Supabase MCP server packages, one file per decision. Each one says what we decided, why, what we turned down and what it costs us.

## Where a record lives

| Decision | Home |
|---|---|
| Public, about this repository | Here in `docs/decisions/`. |
| Public, spans repositories | We record it once in the team's internal shared records. List its title without a number or link under "Decisions that span repositories" below the index table. |
| Cannot be public | Keep it out of this repository and this index. |

Report suspected security problems as [SECURITY.md](../../SECURITY.md) directs and never describe them in records or issues here.

## What a record leaves out

This repository is public. Omit the following from this README, the index and every record, front matter included.

- Private repository names
- Internal links and IDs
- Descriptions of security gaps

The `linear` field keeps its name from the template we share across repositories and holds a public GitHub issue or pull request link here, or `none`.

## When to write one

Write a record when at least one of these is true:

- The decision is hard to undo.
- It affects another team or service.
- Someone will later ask why we did it this way.

A value that changes in days (a pinned version, the list of models) is configuration. It does not get a record.

## How to add one

1. [Open an issue first](../../CONTRIBUTING.md) to propose changing an accepted decision or settle a new design question. Write the record once the team agrees on the approach.
2. Check the index for an existing record. If you find one and the decision is unchanged, add nothing. If the decision changed, supersede the old record.
3. Copy the [`template.md`](template.md) to `NNNN-short-title.md`. Start at `0001`. Add one to the highest existing number for each new record. Never reuse a number.
4. Fill in the front matter and every section. `date` is the day the team made the decision. Set `status` to `proposed`. Where nobody wrote a reason down, write "None recorded". Do not make one up.
5. Add a row at the end of the [index](#index).
6. The person who owns the change opens the pull request. An agent opens it only when the user asks. The record stays `proposed` during review. When the team agrees, reviewers mark it `accepted` in the same pull request before merge, in the record and in its index row. Records on the main branch are `accepted` or `superseded`.

Status is one of `proposed`, `accepted` or `superseded`.

## Rules

- **Accepted decisions come first.** They overrule defaults, habits and style guides. If a change would break one, stop and say so.
- **Code follows the records.** A change that breaks an accepted decision requires the team to change that decision first. Then ship the change and the superseding record in the same pull request.
- **One decision per file.** Two decisions that can change separately get two files.
- **Keep it short.** About 500 words at most.
- **Supersede the whole record.** Point `supersedes` in the new record to the old one. Point `superseded-by` in the old record to the new one. Mark the old record `superseded`, in the record and in its index row. Each accepted record must stand on its own.
- **Refer to a record by its title, with a link.** For public decisions that span repositories, list only the title here.

## Index

| Number | Decision | Status | Applies to |
|---|---|---|---|
| 0001 | [Record decisions in this repository](0001-record-decisions-in-this-repository.md) | proposed | `docs/decisions/` |
| 0002 | [The destructive SQL check decides when to ask, and it fails closed](0002-destructive-sql-check-asks-and-fails-closed.md) | proposed | `packages/mcp-server-supabase/src/sql-confirmation.ts`, `packages/mcp-server-supabase/src/sql-classification-failure.ts`, `packages/mcp-server-supabase/src/tools/` |
| 0003 | [A failed observation never fails a tool call](0003-failed-observation-never-fails-a-tool-call.md) | proposed | `packages/mcp-utils/src/observation.ts`, `packages/mcp-utils/src/server.ts`, `packages/mcp-server-supabase/src/observation.ts`, `packages/mcp-server-supabase/src/tools/confirmation.ts` |
| 0004 | [The `--http` entry is a local server, and services mount the handler](0004-http-entry-is-a-local-server.md) | proposed | `packages/mcp-server-supabase/src/cli.ts`, `packages/mcp-server-supabase/src/transports/local-http-entry.ts`, `scripts/dev-http.mjs`, `package.json`, `CONTRIBUTING.md` |
| 0005 | [One tool definition serves both protocol eras](0005-one-tool-definition-serves-both-protocol-eras.md) | proposed | `packages/mcp-server-supabase/src/server.ts`, `packages/mcp-server-supabase/src/tools/`, `packages/mcp-server-supabase/src/transports/`, `packages/mcp-server-supabase/src/cli.ts` |
| 0006 | [A confirmation is a guardrail, not a guarantee](0006-confirmation-is-a-guardrail-not-a-guarantee.md) | proposed | `SECURITY.md`, `CONTRIBUTING.md`, `packages/mcp-server-supabase/src/tools/` |
| 0007 | [Hosts supply the platform operations that tools call](0007-hosts-supply-platform-operations.md) | proposed | `packages/mcp-server-supabase/src/platform/`, `packages/mcp-server-supabase/src/tools/` |
| 0008 | [List only tools the platform can run](0008-platform-support-limits-the-tool-list.md) | proposed | `packages/mcp-server-supabase/src/platform/types.ts`, `packages/mcp-server-supabase/src/server.ts`, `packages/mcp-server-supabase/src/tools/` |
| 0009 | [Keep old tools callable while clients switch](0009-keep-old-tools-callable.md) | proposed | `CONTRIBUTING.md`, `packages/mcp-utils/src/server.ts`, `packages/mcp-server-supabase/src/tools/` |
| 0010 | [Ship MCP Apps views with the server](0010-ship-app-views-with-the-server.md) | proposed | `packages/mcp-ui/`, `packages/mcp-server-supabase/src/resources/app-resources.ts` |
| 0011 | [Keep data reads separate from opening a view](0011-keep-data-reads-separate-from-views.md) | proposed | `packages/mcp-server-supabase/src/tools/`, `packages/mcp-server-supabase/src/apps/`, `packages/mcp-ui/` |
| 0012 | [Keep payloads out of MCP observations](0012-keep-payloads-out-of-observations.md) | proposed | `packages/mcp-utils/src/observation.ts`, `packages/mcp-server-supabase/src/observation.ts`, `packages/mcp-server-supabase/src/tools/` |
| 0013 | [Mark MCP caller errors at the source](0013-mark-caller-errors-at-the-source.md) | proposed | `packages/mcp-utils/src/errors.ts`, `packages/mcp-server-supabase/src/tools/`, `packages/mcp-server-supabase/src/content-api/` |

### Decisions that span repositories

- Keep Edge Function secret values out of MCP
