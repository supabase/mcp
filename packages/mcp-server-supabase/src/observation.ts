import type {
  ObservationContext as CoreObservationContext,
  RequestObservation as CoreRequestObservation,
  RequestObserver as CoreRequestObserver,
} from '@supabase/mcp-utils';
import type { ElicitationToolName, ViewToolName } from './types.js';
import type { McpAppTrigger, McpAppView } from './apps/index.js';
import type { IssuesTelemetrySummary } from './issues.js';

export type { ObservationEnd, ObservedMethod } from '@supabase/mcp-utils';

export type ObservedTool = ElicitationToolName | ViewToolName | 'other';

export type ConfirmationFeature = 'cost' | 'destructive_sql' | 'notebook';

/** One payload-free summary of a run that reached the notebook cell cap check. */
type NotebookRunFact =
  | Readonly<{
      kind: 'notebook_run';
      outcome: 'refused';
      reason: 'too_many_cells';
    }>
  | Readonly<{
      kind: 'notebook_run';
      outcome: 'completed';
      executed: number;
      skipped: number;
      errored: number;
      budget_exhausted: boolean;
    }>;

/** Payload-free MCP Apps tool call telemetry (maps to `mcp_apps.*` log attributes). */
export type McpAppsToolCallFact = Readonly<{
  kind: 'mcp_apps_tool_call';
  /**
   * Absent when a view called an app-only tool and its name did not arrive:
   * hosts need not forward the request `_meta` that carries it.
   */
  view?: McpAppView;
  apps_enabled: boolean;
  view_instance_id?: string;
  /** Who caused the load: the agent, or the view (`ui`). */
  trigger: McpAppTrigger;
}>;

/** Payload-free advisor issues summary (maps to `mcp_apps.issues.*` log attributes). */
export type McpAppsIssuesFact = Readonly<
  {
    kind: 'mcp_apps_issues';
  } & IssuesTelemetrySummary
>;

/** Payload-free facts recorded by Supabase tools. */
export type ObservationFact =
  | Readonly<{
      kind: 'confirmation_decision';
      feature: ConfirmationFeature;
      route: 'inline' | 'legacy' | 'bypass' | 'blocked';
      reason:
        | 'eligible'
        | 'not_configured'
        | 'capability_missing'
        | 'read_only'
        | 'zero_cost'
        | 'not_destructive'
        | 'not_mutating';
    }>
  | Readonly<{
      kind: 'input_required';
      feature: ConfirmationFeature;
      mode: 'form';
      reason: 'initial' | 'missing_response' | 'changed_quote';
    }>
  | Readonly<{
      kind: 'input_response';
      feature: ConfirmationFeature;
      action: 'accept' | 'decline' | 'cancel';
      /** Ms from minting the prompt's state to the resume request reaching the tool; absent without a usable `issued_at`. */
      elapsed_ms?: number;
      /** Set only on a cancel faster than a person could answer. */
      instant?: true;
    }>
  | Readonly<{
      kind: 'resume_validation';
      feature: ConfirmationFeature;
      result:
        | 'valid'
        | 'missing_response'
        | 'tool_mismatch'
        | 'arguments_mismatch'
        | 'changed_quote'
        | 'expired';
    }>
  | Readonly<{
      kind: 'operation';
      feature: ConfirmationFeature;
      disposition: 'started';
    }>
  | Readonly<{
      kind: 'operation';
      feature: ConfirmationFeature;
      disposition: 'returned' | 'threw';
      durationMs: number;
    }>
  | NotebookRunFact
  | McpAppsToolCallFact
  | McpAppsIssuesFact;

export type ObservationContext = CoreObservationContext<ObservedTool>;
export type RequestObservation = CoreRequestObservation<ObservationFact>;
export type RequestObserver = CoreRequestObserver<
  ObservedTool,
  ObservationFact
>;
