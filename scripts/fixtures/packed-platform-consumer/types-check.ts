import {
  createSupabaseMcpHandler,
  createSupabaseMcpServer,
  createToolSchemas,
  CURRENT_ELICITATION_TOOLS,
  type ElicitationToolName,
  type SupabaseMcpServerOptions,
} from '@supabase/mcp-server-supabase';
import type * as Supabase from '@supabase/mcp-server-supabase';
import {
  regexClassifier,
  SqlClassifierCallError,
  SqlClassifierUnavailableError,
  withFallback,
  type SqlConfirmationClassifier,
} from '@supabase/mcp-server-supabase/sql-confirmation';
import {
  createMcpServer,
  tool,
  type McpServerOptions,
} from '@supabase/mcp-utils';
import type * as Utils from '@supabase/mcp-utils';
import { z } from 'zod/v4';

// A stubbed `account` platform, whose seven operations only ever run on a
// tool call and so can reject here. It buys the thing that matters: asking
// for the `account` feature group makes the server register real tools, so
// the typecheck covers the zod-backed tool surface rather than an empty one.
const account: SupabaseMcpServerOptions['platform']['account'] = {
  listOrganizations: () => Promise.reject(new Error('not implemented')),
  getOrganization: () => Promise.reject(new Error('not implemented')),
  listProjects: () => Promise.reject(new Error('not implemented')),
  getProject: () => Promise.reject(new Error('not implemented')),
  createProject: () => Promise.reject(new Error('not implemented')),
  pauseProject: () => Promise.reject(new Error('not implemented')),
  restoreProject: () => Promise.reject(new Error('not implemented')),
};

const options: SupabaseMcpServerOptions = {
  platform: { account },
  features: ['account'],
};

const optionsWithResultCaps: SupabaseMcpServerOptions = {
  ...options,
  listMigrationsMaxResultBytes: 50_000,
  listTablesMaxResultBytes: Number.POSITIVE_INFINITY,
};
void optionsWithResultCaps;

const dbSchemas = createToolSchemas({
  features: ['database'],
  projectScoped: true,
});
type MigrationsOutput = z.infer<typeof dbSchemas.list_migrations.outputSchema>;
type TablesOutput = z.infer<typeof dbSchemas.list_tables.outputSchema>;
const migrationsNoticeCheck: string | undefined = ({} as MigrationsOutput)
  .notice;
const tablesNoticeCheck: string | undefined = ({} as TablesOutput).notice;
void migrationsNoticeCheck;
void tablesNoticeCheck;

const handler = createSupabaseMcpHandler(options);

// Touch every member of the public McpHttpHandler shape so a signature
// change here fails the typecheck, not just a missing export.
void handler.fetch;
void handler.close;
void handler.notify;
void handler.bus;

// The unified `elicitation` option, and the `ElicitationToolName`/
// `CURRENT_ELICITATION_TOOLS` catalog it's typed against, are part of the
// packed public declaration surface: a shape drift here must fail this
// typecheck rather than surface only in an internal test.
const enabledTools: readonly ElicitationToolName[] = CURRENT_ELICITATION_TOOLS;

// The SQL classifier contract comes from its own subpath, and the server
// option takes what that subpath builds.
const classifier: SqlConfirmationClassifier = withFallback(async () => {
  throw new SqlClassifierUnavailableError('parser failed to load');
}, regexClassifier);
void SqlClassifierCallError;

const optionsWithElicitation: SupabaseMcpServerOptions = {
  platform: { account },
  features: ['account'],
  elicitation: {
    requestState: {
      key: 'a'.repeat(32),
      principal: 'packed-consumer-fixture',
    },
    confirmation: { enabledTools, ttlSeconds: 600 },
    secretCollection: {
      connectUrlTemplate:
        'https://example.com/dashboard/mcp/secrets?ref={ref}&name={name}',
      ttlSeconds: 120,
    },
  },
};

const handlerWithElicitation = createSupabaseMcpHandler(optionsWithElicitation);
void handlerWithElicitation.fetch;

type Fact = Readonly<{ kind: 'operation'; phase: 'started' | 'finished' }>;

const observer: Utils.RequestObserver<'named', Fact> = (context) => {
  if (context.method === 'tools/call') {
    const bucket: 'named' | 'other' = context.tool;
    void bucket;
  } else {
    // @ts-expect-error Non-call contexts have no tool field.
    void context.tool;
  }
  return {
    record: async (fact) => {
      const phase: 'started' | 'finished' = fact.phase;
      void phase;
    },
    end: (result) => {
      void result.durationMs;
    },
  };
};
const observedTool = tool({
  description: 'Typed observation controls',
  parameters: z.object({}),
  outputSchema: z.object({ ok: z.boolean() }),
  execute: async (
    _params,
    _context,
    observation?: Utils.ToolObservation<Fact>
  ) => {
    observation?.record({ kind: 'operation', phase: 'started' });
    observation?.setOutcome('completed');
    // @ts-expect-error The producer cannot end the handler-owned scope.
    observation?.end();
    // @ts-expect-error Custom facts must match the declared contract.
    observation?.record({ kind: 'raw', payload: 'unexpected' });
    return { ok: true };
  },
});
// Existing one-/two-argument implementations remain assignable.
const oneArgument: typeof observedTool.execute = async (_params) => ({
  ok: true,
});
const twoArguments: typeof observedTool.execute = async (
  _params,
  _context
) => ({ ok: true });
void oneArgument;
void twoArguments;
const coreOptions: McpServerOptions<'named', Fact> = {
  name: 'packed-observer',
  version: '0.0.0',
  observer,
  classifyTool: (name) => (name === 'observed' ? 'named' : 'other'),
  tools: { observed: observedTool },
};
void createMcpServer(coreOptions);

const sqlFeature: Supabase.ConfirmationFeature = 'destructive_sql';
const notebookFeature: Supabase.ConfirmationFeature = 'notebook';
const sqlFacts = [
  {
    kind: 'confirmation_decision',
    feature: sqlFeature,
    route: 'bypass',
    reason: 'not_destructive',
  },
  {
    kind: 'confirmation_decision',
    feature: notebookFeature,
    route: 'bypass',
    reason: 'not_mutating',
  },
  { kind: 'operation', feature: sqlFeature, disposition: 'started' },
  {
    kind: 'operation',
    feature: sqlFeature,
    disposition: 'returned',
    durationMs: 1,
  },
  {
    kind: 'operation',
    feature: sqlFeature,
    disposition: 'threw',
    durationMs: 2,
  },
  { kind: 'notebook_run', outcome: 'refused', reason: 'too_many_cells' },
  {
    kind: 'notebook_run',
    outcome: 'completed',
    executed: 3,
    skipped: 2,
    errored: 1,
    budget_exhausted: true,
  },
  {
    kind: 'mcp_apps_tool_call',
    view: 'issues',
    view_instance_id: '00000000-0000-4000-8000-000000000000',
    apps_enabled: true,
    trigger: 'agent',
  },
  {
    kind: 'mcp_apps_issues',
    total_count: 3,
    error_count: 1,
    warning_count: 1,
    info_count: 1,
    security_count: 1,
    performance_count: 1,
    health_count: 1,
    unavailable_checks: ['health'],
  },
] satisfies Supabase.ObservationFact[];
void sqlFacts;
const supabaseObserver: Supabase.RequestObserver = (context) => {
  if (context.method === 'tools/call') {
    const tool:
      | 'create_project'
      | 'create_branch'
      | 'execute_sql'
      | 'apply_migration'
      | 'run_notebook'
      | 'delete_notebook'
      | 'show_issues'
      | 'app_paginate_issues'
      | 'app_get_issue'
      | 'show_query'
      | 'app_run_query'
      | 'other' = context.tool;
    void tool;
  } else {
    // @ts-expect-error Supabase non-call contexts have no tool field.
    void context.tool;
  }
  return {
    record: (fact) => {
      if (fact.kind === 'notebook_run') {
        if (fact.outcome === 'completed') {
          const counts: Readonly<{
            executed: number;
            skipped: number;
            errored: number;
            budget_exhausted: boolean;
          }> = fact;
          void counts;
        } else {
          const reason: 'too_many_cells' = fact.reason;
          void reason;
        }
        return;
      }
      if (fact.kind === 'mcp_apps_tool_call') {
        const appCall: Readonly<{
          view?: Supabase.McpAppView;
          view_instance_id?: string;
          apps_enabled: boolean;
          trigger: Supabase.McpAppTrigger;
        }> = fact;
        void appCall;
        return;
      }
      if (fact.kind === 'mcp_apps_issues') {
        const issuesSummary: Supabase.IssuesTelemetrySummary = fact;
        void issuesSummary;
        return;
      }
      const feature: 'cost' | 'destructive_sql' | 'notebook' = fact.feature;
      void feature;
      if (fact.kind === 'operation' && fact.disposition !== 'started') {
        const durationMs: number = fact.durationMs;
        void durationMs;
      }
    },
    end: (result) => {
      void result.durationMs;
    },
  };
};
const observedSupabaseOptions: SupabaseMcpServerOptions = {
  ...options,
  observer: supabaseObserver,
};
void createSupabaseMcpServer(observedSupabaseOptions);
void createSupabaseMcpHandler(observedSupabaseOptions);

// The option that carries the views' telemetry config. The wire types the
// views read it with are internal.
void createSupabaseMcpServer({
  ...options,
  appsTelemetry: {
    posthogHost: 'https://us.i.posthog.com',
    posthogKey: 'phc_public',
  },
});
