import type {
  CallToolResult,
  ServerContext,
} from '@modelcontextprotocol/server';
import { ToolCallerError, type ToolObservation } from '@supabase/mcp-utils';
import { z } from 'zod/v4';
import { VIEW_DATA_META_KEY } from '../apps/index.js';
import {
  type GetIssueToolName,
  INVALID_CURSOR_CODE,
  ISSUE_NOT_FOUND_CODE,
  type PaginateIssuesToolName,
  type ShowIssuesViewData,
} from '../apps/show-issues.js';
import {
  filterAndSortIssues,
  getAdvisorAdapters,
  issueSchema,
  issueSeveritySchema,
  issueTypeSchema,
  issuesResultSchema,
  mustPropagateCheckFailure,
  normalizeIssues,
  readIssues,
  summarizeIssuesTelemetry,
  type IssueCategory,
  type IssuesResult,
  type IssueType,
} from '../issues.js';
import {
  countIssues,
  decodeIssuesCursor,
  InvalidIssuesCursorError,
  ISSUES_PAGE_DEFAULT_LIMIT,
  type IssuesPage,
  issuesOfType,
  issuesPageSchema,
  pageIssues,
} from '../issues-page.js';
import type { ObservationFact } from '../observation.js';
import { resolveLogWindow } from '../logs.js';
import {
  logsServiceSchema,
  type DebuggingOperations,
  type LogsDialect,
} from '../platform/types.js';
import { SHOW_ISSUES_UI_URI } from '../resources/app-resources.js';
import {
  getIssueInputSchema,
  paginateIssuesInputSchema,
  SHOW_ISSUES_TYPE_DESCRIPTION,
  showIssuesInputSchema,
} from './show-issues-inputs.js';
import {
  injectableTool,
  type ToolDefs,
  wrapWithUntrustedDataBoundary,
} from './util.js';

export const DEFAULT_LOGS_DIALECT: LogsDialect = 'clickhouse';

type DebuggingToolsOptions = {
  debugging: DebuggingOperations;
  projectId?: string;
  readOnly?: boolean;
};

const getLogsInputSchema = z.object({
  project_id: z.string(),
  service: logsServiceSchema.describe('The service to fetch logs for'),
  iso_timestamp_start: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      'The start of the log window as an ISO 8601 timestamp, including a UTC "Z" suffix or explicit offset. Defaults to 24 hours before the end of the window. Must be before iso_timestamp_end and at most 24 hours before it (the end defaults to now).'
    ),
  iso_timestamp_end: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      'The end of the log window as an ISO 8601 timestamp, including a UTC "Z" suffix or explicit offset. Defaults to the current time. Must be after iso_timestamp_start and at most 24 hours after it.'
    ),
});

const getLogsOutputSchema = z.object({
  result: z.unknown(),
});

function buildQueryLogsInputSchema(sqlDescription: string) {
  return z.object({
    project_id: z.string(),
    sql: z.string().min(1).describe(sqlDescription),
    iso_timestamp_start: z.iso
      .datetime({ offset: true })
      .optional()
      .describe(
        'The start of the log window as an ISO 8601 timestamp, including a UTC "Z" suffix or explicit offset. Defaults to 24 hours before the end of the window. Must be before iso_timestamp_end and at most 24 hours before it (the end defaults to now).'
      ),
    iso_timestamp_end: z.iso
      .datetime({ offset: true })
      .optional()
      .describe(
        'The end of the log window as an ISO 8601 timestamp, including a UTC "Z" suffix or explicit offset. Defaults to the current time. Must be after iso_timestamp_start and at most 24 hours after it.'
      ),
  });
}

/**
 * Builds the `query_logs` copy for one dialect from the shared wording, so only
 * the parts that genuinely differ per dialect are supplied: the SQL dialect
 * `name`, the `logsNoun` for how logs are exposed (ClickHouse serves a single
 * unified stream, BigQuery serves per-service tables), and the `schemaHint`.
 */
function buildQueryLogsCopy({
  name,
  logsNoun,
  schemaHint,
}: {
  name: string;
  logsNoun: string;
  schemaHint: string;
}) {
  return {
    schemaHint,
    description: `Runs a custom read-only ${name} SQL query against a Supabase project's ${logsNoun}, for filtering, aggregating, or joining across log fields more precisely than a simple per-service log dump. When the user asks about a specific time range, always pass iso_timestamp_start and iso_timestamp_end to match it; otherwise the query defaults to the last 24 hours and will return results from a wider window than intended. The window must be 24 hours or less and iso_timestamp_start must be before iso_timestamp_end; other windows are rejected. If you pass only iso_timestamp_start, the end defaults to now, so for a past time range pass both timestamps. For a longer range, make one call per 24-hour slice. Do not poll this tool in a loop.`,
    parameters: buildQueryLogsInputSchema(
      `A read-only ${name} SQL query to run against the project's ${logsNoun}. ${schemaHint}`
    ),
  };
}

/**
 * The `query_logs` tool copy, keyed by the dialect its logs endpoint speaks. The
 * whole description and `sql` param hint are swapped per dialect — no conditional
 * prose the model has to reason about. `schemaHint` mirrors how each backend
 * exposes logs: hosted ClickHouse serves a single `logs` table filtered by
 * `source`, while self-hosted BigQuery (Logflare) serves one source table per
 * service with fields nested under `metadata` (see
 * `apps/studio/lib/api/self-hosted/logs.ts` in `supabase`). Precomputed at module
 * level because zod schemas with `.describe()` auto-register in the global
 * registry, so rebuilding them per `getDebuggingTools` call would grow it
 * unboundedly.
 */
export const queryLogsByDialect = {
  clickhouse: buildQueryLogsCopy({
    name: 'ClickHouse',
    logsNoun: 'unified logs stream',
    schemaHint:
      "Logs are exposed through a `logs` table; filter by `source` (common values include 'edge_logs', 'postgres_logs', and 'function_edge_logs', but this list is not exhaustive — run `select distinct source from logs` to discover the sources available for this project) and read nested fields via `log_attributes['<key>']`.",
  }),
  bigquery: buildQueryLogsCopy({
    name: 'BigQuery',
    logsNoun: 'logs',
    schemaHint:
      "Each service has its own source table (common ones include 'edge_logs', 'postgres_logs', and 'function_edge_logs', but the set is not exhaustive — other per-service tables, e.g. Data API and pooler logs, also exist); read nested fields by cross joining `unnest(metadata) as m` and then `m.<field>` (unnest further for nested structs such as `m.request` or `m.parsed`).",
  }),
} as const satisfies Record<
  LogsDialect,
  {
    schemaHint: string;
    description: string;
    parameters: z.ZodType;
  }
>;

const queryLogsOutputSchema = z.object({
  result: z.unknown(),
});

const getAdvisorsInputSchema = z.object({
  project_id: z.string(),
  type: z
    .enum(['security', 'performance', 'health'])
    .describe('The type of advisors to fetch'),
});

const legacyAdvisorsInputSchema = getAdvisorsInputSchema.extend({
  type: z
    .enum(['security', 'performance'])
    .describe('The type of advisors to fetch'),
});

const getAdvisorsOutputSchema = z.object({
  result: z.unknown(),
});

/** Fields the API repeats verbatim on every finding of the same lint. */
const SHARED_LINT_FIELDS: readonly string[] = [
  'name',
  'title',
  'level',
  'facing',
  'categories',
  'description',
  'remediation',
];

/**
 * `cache_key` is mainly used for Studio's advisor UI, for selecting individual
 * lints via the `id` query param. Not meaningful for MCP clients.
 * https://github.com/supabase/supabase/blob/d5ee11bea0cba0149d16715aabb088d03c10be36/apps/studio/pages/project/%5Bref%5D/advisors/security.tsx#L64
 */
const DROPPED_LINT_FIELDS: readonly string[] = ['cache_key'];

type AdvisorLint = Record<string, unknown>;

type GroupedAdvisorLint = {
  count: number;
  findings: AdvisorLint[];
} & AdvisorLint;

function isAdvisorLintArray(value: unknown): value is AdvisorLint[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === 'object' && item !== null)
  );
}

/**
 * Collapses a flat lint list into one entry per distinct lint, with the
 * per-object findings underneath. Keyed on every shared field, so findings only
 * merge when all of them match.
 */
export function groupAdvisorLints(lints: AdvisorLint[]): GroupedAdvisorLint[] {
  const groups = new Map<string, GroupedAdvisorLint>();

  for (const lint of lints) {
    const shared: AdvisorLint = {};
    const finding: AdvisorLint = {};

    for (const [key, value] of Object.entries(lint)) {
      if (DROPPED_LINT_FIELDS.includes(key)) {
        continue;
      }
      if (SHARED_LINT_FIELDS.includes(key)) {
        shared[key] = value;
      } else {
        finding[key] = value;
      }
    }

    const key = JSON.stringify(shared);

    const group = groups.get(key);
    if (group) {
      group.count += 1;
      group.findings.push(finding);
    } else {
      groups.set(key, { ...shared, count: 1, findings: [finding] });
    }
  }

  return Array.from(groups.values());
}

/**
 * Groups the lints in an advisors response and leaves the rest of the payload
 * alone. An unrecognised shape passes through, so an API change degrades to the
 * ungrouped response instead of throwing.
 */
export function groupAdvisorsResult(result: unknown): unknown {
  if (typeof result !== 'object' || result === null || !('lints' in result)) {
    return result;
  }

  const { lints } = result as { lints: unknown };
  if (!isAdvisorLintArray(lints)) {
    return result;
  }

  return { ...result, lints: groupAdvisorLints(lints) };
}

const getIssuesInputSchema = z.object({
  project_id: z.string(),
  type: issueTypeSchema.default('all'),
  severity: issueSeveritySchema
    .default('info')
    .describe(
      'Minimum issue severity; each issue includes up to 20 findings, highest severity first, and affected_count gives the total'
    ),
  issue_ids: z
    .array(z.string())
    .min(1)
    .optional()
    .describe(
      'Only return these issue IDs, e.g. the ones the user selected. Omit to return all issues.'
    ),
});

// Clients without the health check see the other types only.
const legacyIssueTypeSchema = issueTypeSchema.exclude(['health']);

const legacyIssuesInputSchema = getIssuesInputSchema.extend({
  type: legacyIssueTypeSchema.default('all'),
});

const legacyShowIssuesInputSchema = showIssuesInputSchema.extend({
  type: legacyIssueTypeSchema
    .default('all')
    .describe(SHOW_ISSUES_TYPE_DESCRIPTION),
});

// The result is a sentence for the model, with the view's data in `_meta`.
const showIssuesOutputSchema = z.object({});

export const debuggingToolDefs = {
  get_issues: {
    description:
      'Gets current project issues grouped by check, with security, performance, and health check coverage, for you to investigate and fix. Use it when the user asks you to fix or debug something, e.g. "Why are my queries slow?", to verify a fix after DDL changes, or when they explicitly ask for informational ("info") findings. IDs identify checks within this project, not persistent incidents. An unavailable check is not a clean assessment, and an unsupported check means the platform does not offer that category. Include docs_url as a clickable remediation link.',
    parameters: getIssuesInputSchema,
    outputSchema: issuesResultSchema,
    annotations: {
      title: 'Get project issues',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  show_issues: {
    description:
      'Shows the user a single interactive view of the project\'s warning and critical security, performance, and health issues, where they can browse them and select the ones to review or fix with you. Use it for general browsing when the user asks to see, check, or list their issues, e.g. "What issues does my project have?" The view already shows all warning and critical findings, so do not read or summarize them yourself. Use get_issues instead when the user explicitly asks for informational ("info") findings.',
    parameters: showIssuesInputSchema,
    outputSchema: showIssuesOutputSchema,
    annotations: {
      title: 'Show project issues',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    viewOnly: true,
    _meta: { ui: { resourceUri: SHOW_ISSUES_UI_URI } },
  },
  // The view calls this by `PaginateIssuesToolName` (see below).
  app_paginate_issues: {
    description:
      "Gets one page of the project's issues for the issues view, most severe first. Only the view calls this tool.",
    parameters: paginateIssuesInputSchema,
    outputSchema: issuesPageSchema,
    annotations: {
      title: 'Page project issues',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    viewOnly: true,
    _meta: { ui: { visibility: ['app'] } },
  },
  // The view calls this by `GetIssueToolName` (see below).
  app_get_issue: {
    description:
      "Gets one of the project's issues in full for the issues view: its description, docs link and up to 20 affected objects, most severe first, with affected_count giving the total. Only the view calls this tool.",
    parameters: getIssueInputSchema,
    outputSchema: issueSchema,
    annotations: {
      title: 'Get project issue',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    viewOnly: true,
    _meta: { ui: { visibility: ['app'] } },
  },
  get_logs: {
    description:
      'Gets logs for a Supabase project by service type. When the user asks about a specific time range, always pass iso_timestamp_start and iso_timestamp_end to match it; otherwise each call defaults to the last 24 hours and will return logs from a wider window than intended. The window must be 24 hours or less and iso_timestamp_start must be before iso_timestamp_end; other windows are rejected. If you pass only iso_timestamp_start, the end defaults to now, so for a past time range pass both timestamps. For a longer range, make one call per 24-hour slice. Edge Function logs are split by kind: `edge-function` returns invocation/request logs, while `edge-function-runtime` returns console output from inside the function. Query one service first, then correlate with other services by timestamp or error anchors. Do not poll get_logs in a loop.',
    parameters: getLogsInputSchema,
    outputSchema: getLogsOutputSchema,
    annotations: {
      title: 'Get project logs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  query_logs: {
    description: queryLogsByDialect[DEFAULT_LOGS_DIALECT].description,
    parameters: queryLogsByDialect[DEFAULT_LOGS_DIALECT].parameters,
    outputSchema: queryLogsOutputSchema,
    annotations: {
      title: 'Query project logs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  get_advisors: {
    description:
      'Planned for future deprecation. Prefer get_issues, which covers the same checks and reports when a check is unavailable. Gets a list of advisory notices for the Supabase project, covering security vulnerabilities, performance improvements, and health issues. Include the remediation URL as a clickable link so that the user can reference the issue themselves.',
    parameters: getAdvisorsInputSchema,
    outputSchema: getAdvisorsOutputSchema,
    annotations: {
      title: 'Get project advisors',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
} as const satisfies ToolDefs;

/**
 * Fails typecheck if `app_paginate_issues` is renamed without the view's
 * `PaginateIssuesToolName`.
 */
export type PaginateIssuesToolDef =
  (typeof debuggingToolDefs)[PaginateIssuesToolName];

/**
 * Fails typecheck if `app_get_issue` is renamed without the view's
 * `GetIssueToolName`.
 */
export type GetIssueToolDef = (typeof debuggingToolDefs)[GetIssueToolName];

export function getDebuggingTools({
  debugging,
  projectId,
  readOnly = false,
}: DebuggingToolsOptions) {
  const project_id = projectId;
  const { queryLogs } = debugging;
  const advisorAdapters = getAdvisorAdapters(debugging);
  const logsDialect = debugging.logsDialect ?? DEFAULT_LOGS_DIALECT;

  return {
    get_logs: injectableTool({
      ...debuggingToolDefs.get_logs,
      // query_logs supersedes get_logs wherever ClickHouse-backed querying is
      // available; keep get_logs callable for platforms/clients without it.
      hidden: Boolean(queryLogs),
      inject: { project_id },
      execute: async ({
        project_id,
        service,
        iso_timestamp_start,
        iso_timestamp_end,
      }) => {
        const result = await debugging.getLogs(project_id, {
          service,
          ...resolveLogWindow(iso_timestamp_start, iso_timestamp_end),
        });
        return { result: wrapWithUntrustedDataBoundary(result) };
      },
    }),
    ...(queryLogs && {
      query_logs: injectableTool({
        ...debuggingToolDefs.query_logs,
        // Pick the whole description/param hint for the platform's dialect
        // rather than branching on the environment inside the prose.
        description: queryLogsByDialect[logsDialect].description,
        parameters: queryLogsByDialect[logsDialect].parameters,
        inject: { project_id },
        execute: async ({
          project_id,
          sql,
          iso_timestamp_start,
          iso_timestamp_end,
        }) => {
          const result = await queryLogs(project_id, {
            sql,
            ...resolveLogWindow(iso_timestamp_start, iso_timestamp_end),
          });
          return { result: wrapWithUntrustedDataBoundary(result) };
        },
      }),
    }),
    get_issues: injectableTool({
      ...debuggingToolDefs.get_issues,
      parameters: advisorAdapters.health
        ? getIssuesInputSchema
        : legacyIssuesInputSchema,
      inject: { project_id },
      execute: async (
        { project_id, type, severity, issue_ids },
        _ctx: ServerContext,
        observation?: ToolObservation<ObservationFact>
      ) => {
        const { issues, checks } = await readIssues(
          debugging,
          project_id,
          type
        );
        observation?.record({
          kind: 'mcp_apps_issues',
          ...summarizeIssuesTelemetry({ issues, checks }),
        });
        const result: IssuesResult = {
          issues: filterAndSortIssues(
            issue_ids
              ? issues.filter((issue) => issue_ids.includes(issue.id))
              : issues,
            severity
          ),
          checks,
        };
        return result;
      },
    }),
    show_issues: injectableTool({
      ...debuggingToolDefs.show_issues,
      parameters: advisorAdapters.health
        ? showIssuesInputSchema
        : legacyShowIssuesInputSchema,
      inject: { project_id },
      execute: async (
        { project_id, type },
        ctx: ServerContext,
        observation?: ToolObservation<ObservationFact>
      ): Promise<CallToolResult> => {
        const page = await firstIssuesPage({
          debugging,
          project_id,
          type,
          limit: ISSUES_PAGE_DEFAULT_LIMIT,
          observation,
        });
        const now = new Date();
        const conversationScope = conversationScopeOf(ctx);
        const viewData: ShowIssuesViewData = {
          page,
          paging: { type, project_id: projectId ? null : project_id },
          opened: { at: now.getTime(), project: project_id },
          ...(conversationScope && { conversation_scope: conversationScope }),
          context: {
            project: { id: project_id },
            connection: { readOnly, scopedProjectId: projectId ?? null },
          },
        };
        const unavailable = page.checks
          .filter((check) => check.status === 'unavailable')
          .map((check) => check.type);
        const one = unavailable.length === 1;
        // A count of 0 from checks that all failed would read as a clean
        // project, so that is an error instead.
        if (
          unavailable.length > 0 &&
          !page.checks.some((check) => check.status === 'complete')
        ) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Could not read the project's issues: the ${joinChecks(unavailable)} ${one ? 'check is' : 'checks are'} unavailable. This does not mean the project has no issues.`,
              },
            ],
          };
        }
        const count = `${page.total} ${page.total === 1 ? 'issue' : 'issues'}`;
        const partial =
          unavailable.length > 0
            ? ` Partial: the ${joinChecks(unavailable)} ${one ? 'check' : 'checks'} could not be read, so ${one ? 'its' : 'their'} issues are not counted.`
            : '';
        return {
          content: [
            {
              type: 'text',
              text: `Opened the issues view for the user. It lists ${count}.${partial} The user can already see and select issues in the view; wait for them to pick issues or ask before calling get_issues.`,
            },
          ],
          _meta: { [VIEW_DATA_META_KEY]: viewData },
        };
      },
    }),
    // The view cannot see which advisors this platform has, so this schema is
    // the same everywhere. A category the platform cannot read pages as empty,
    // and `checks` marks it unsupported.
    app_paginate_issues: injectableTool({
      ...debuggingToolDefs.app_paginate_issues,
      inject: { project_id },
      execute: async (
        { project_id, type, cursor, limit, counts },
        _ctx: ServerContext,
        observation?: ToolObservation<ObservationFact>
      ) => {
        // Reject a bad cursor, an empty one included, before reading any
        // advisors.
        const after =
          cursor === undefined ? undefined : decodeCursorForTool(cursor, type);
        if (!after) {
          // A first page, which is also how the view refreshes. A category's
          // first load in the view keeps the counts it has, so it asks for
          // none.
          return firstIssuesPage({
            debugging,
            project_id,
            type,
            limit,
            counts,
            observation,
          });
        }
        // A later page reads only `type`.
        const result = issuesOfType(
          await readIssues(debugging, project_id, type),
          type
        );
        return pageIssues(result, { type, after, limit });
      },
    }),
    app_get_issue: injectableTool({
      ...debuggingToolDefs.app_get_issue,
      inject: { project_id },
      execute: async ({ project_id, id, category }) => {
        // The same issues `get_issues` returns: affected objects most severe
        // first and capped, with `affected_count` the true total. Only the
        // issue's own check is read, and the issue must be in it.
        const { issues, checks } = await readIssues(
          debugging,
          project_id,
          category
        );
        const issue = issues.find(
          (issue) => issue.id === id && issue.category === category
        );
        if (issue) return issue;
        if (checks.some((check) => check.status === 'unavailable')) {
          throw new ToolCallerError(
            `Could not find issue "${id}", but the ${category} check could not be read, so it may still exist.`
          );
        }
        throw new ToolCallerError(
          `The project has no issue "${id}". It may have been fixed since the issues were read.`,
          { code: ISSUE_NOT_FOUND_CODE }
        );
      },
    }),
    get_advisors: injectableTool({
      ...debuggingToolDefs.get_advisors,
      parameters: debugging.getHealthAdvisors
        ? getAdvisorsInputSchema
        : legacyAdvisorsInputSchema,
      inject: { project_id },
      execute: async (
        { project_id, type }: z.infer<typeof getAdvisorsInputSchema>,
        _ctx: ServerContext,
        observation?: ToolObservation<ObservationFact>
      ) => {
        const adapter = advisorAdapters[type];
        if (!adapter)
          throw new ToolCallerError(
            'Health advisors are not supported by this platform'
          );
        let result: unknown;
        try {
          result = await adapter(project_id);
        } catch (error) {
          if (!mustPropagateCheckFailure(error)) {
            observation?.record({
              kind: 'mcp_apps_issues',
              ...summarizeIssuesTelemetry({
                issues: [],
                checks: [{ type, status: 'unavailable', reason: '' }],
              }),
            });
          }
          throw error;
        }
        try {
          // Only marks a check unavailable when the adapter throws.
          observation?.record({
            kind: 'mcp_apps_issues',
            ...summarizeIssuesTelemetry(normalizeIssues(result, type)),
          });
        } catch {
          // Ignore unrecognised advisor shapes so telemetry never fails the tool call.
        }
        return { result: groupAdvisorsResult(result) };
      },
    }),
  };
}

/**
 * The host's id for the conversation of this tool call, from the request's
 * `_meta`: ChatGPT sends `openai/session`. Read from the request alone and
 * stored nowhere.
 */
function conversationScopeOf(ctx: ServerContext) {
  const session = ctx.mcpReq._meta?.['openai/session'];
  return typeof session === 'string' && session ? session : undefined;
}

/**
 * The first page of `type`'s issues, as `show_issues` opens the view with and
 * `app_paginate_issues` refreshes it with. With `counts`, the default, reads
 * every category, so `counts` covers the whole project whatever `type` is;
 * without, reads only `type` and leaves `counts` out. The rest of the page,
 * and the issues summary it records, cover only `type`.
 */
async function firstIssuesPage({
  debugging,
  project_id,
  type,
  limit,
  counts = true,
  observation,
}: {
  debugging: DebuggingOperations;
  project_id: string;
  type: IssueType;
  limit: number;
  counts?: boolean;
  observation?: ToolObservation<ObservationFact>;
}): Promise<IssuesPage> {
  const read = await readIssues(debugging, project_id, counts ? 'all' : type);
  const result = issuesOfType(read, type);
  observation?.record({
    kind: 'mcp_apps_issues',
    ...summarizeIssuesTelemetry(result),
  });
  const page = pageIssues(result, { type, limit });
  return counts ? { ...page, counts: countIssues(read) } : page;
}

/** "health", "security and health", "security, performance and health". */
function joinChecks(types: IssueCategory[]) {
  return types.length > 1
    ? `${types.slice(0, -1).join(', ')} and ${types.at(-1)}`
    : (types[0] ?? '');
}

/** Decodes a cursor, turning a bad one into an error the caller can act on. */
function decodeCursorForTool(cursor: string, type: IssueType) {
  try {
    return decodeIssuesCursor(cursor, type);
  } catch (error) {
    if (error instanceof InvalidIssuesCursorError) {
      throw new ToolCallerError(error.message, {
        cause: error,
        code: INVALID_CURSOR_CODE,
      });
    }
    throw error;
  }
}
