/**
 * The issues view's own product events, which `useMcpView` sends with the
 * general ones (see `shared/telemetry.ts`). Never a title, description or
 * affected object: an issue goes out only as its lint name (when known),
 * category and severity.
 */
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import { z } from 'zod';
import { displayModeSchema, type OwnEvents } from '../../shared/telemetry';
import {
  categorySchema,
  count,
  filterSchema,
  severitySchema,
} from './issues-schema';

/**
 * The Supabase advisor lint names, the only ones events send. An issue's ID
 * is its lint name, but a custom platform can return any string there, a
 * table name included, so an unknown one is sent as `REDACTED_LINT_NAME`
 * (the view still uses it). From splinter's lints (github.com/supabase/splinter, `lints/` as of
 * cc529aa) and Supabase Studio's `lintInfoMap` (github.com/supabase/supabase,
 * `apps/studio/components/interfaces/Linter/Linter.utils.tsx` as of
 * df79878).
 */
export const KNOWN_LINT_NAMES: ReadonlySet<string> = new Set([
  'anon_dynamic_sql_function_executable',
  'anon_security_definer_function_executable',
  'auth_allow_anonymous_sign_ins',
  'auth_db_connections_absolute',
  'auth_insufficient_mfa_options',
  'auth_leaked_password_protection',
  'auth_otp_long_expiry',
  'auth_otp_short_length',
  'auth_password_policy_missing',
  'auth_rls_initplan',
  'auth_users_exposed',
  'authenticated_dynamic_sql_function_executable',
  'authenticated_security_definer_function_executable',
  'autovacuum_disabled',
  'db_connection_limit_reached',
  'db_not_reachable',
  'duplicate_index',
  'extension_in_public',
  'extension_versions_outdated',
  'fkey_to_auth_unique',
  'foreign_table_in_api',
  'function_search_path_mutable',
  'insecure_queue_exposed_in_api',
  'instance_alert_firing',
  'instance_db_down',
  'leaked_service_key',
  'log_auth_error_rate_high',
  'log_data_api_error_rate_high',
  'log_edge_function_error_rate_high',
  'log_storage_error_rate_high',
  'materialized_view_in_api',
  'multiple_permissive_policies',
  'network_restrictions_not_set',
  'no_backup_admin',
  'no_primary_key',
  'password_requirements_min_length',
  'pg_graphql_anon_table_exposed',
  'pg_graphql_authenticated_table_exposed',
  'pitr_archiving_stale',
  'pitr_not_enabled',
  'policy_exists_rls_disabled',
  'public_bucket_allows_listing',
  'realtime_authorization_timeouts',
  'realtime_concurrent_users_near_limit',
  'realtime_postgres_changes_spike',
  'rls_disabled_in_public',
  'rls_enabled_no_policy',
  'rls_policy_always_true',
  'rls_references_user_metadata',
  'security_definer_view',
  'sensitive_columns_exposed',
  'ssl_not_enforced',
  'table_bloat',
  'unindexed_foreign_keys',
  'unsupported_reg_types',
  'unused_index',
  'vulnerable_postgres_version',
]);

/** What an event sends in place of a lint name it does not know. */
export const REDACTED_LINT_NAME = '<redacted>';

/** A lint name as sent: `REDACTED_LINT_NAME` unless in `KNOWN_LINT_NAMES`. */
const lintNameSchema = z
  .string()
  .catch(REDACTED_LINT_NAME)
  .transform((name) =>
    KNOWN_LINT_NAMES.has(name) ? name : REDACTED_LINT_NAME
  );

const refreshTriggerSchema = z.enum(['user', 'agent']);

export const issuesEvents = {
  /** The category filter changed (fill layout). */
  mcp_app_filter_changed: z.object({
    type: filterSchema,
    /** Whether the category's list was loaded already: no request was sent. */
    cached: z.boolean(),
  }),
  /** An issue's detail opened, including again after it was read once. */
  mcp_app_issue_detail_opened: z.object({
    lint_name: lintNameSchema,
    category: categorySchema,
    severity: severitySchema,
  }),
  mcp_app_followup_sent: z.object({
    action: z.literal('review_selected'),
    outcome: z.enum(['sent', 'refused', 'invalid']),
    /** The number of issues sent: the selection, or 1 from a detail. */
    selected_count: count,
    /**
     * The advisor lint names (e.g. `rls_disabled_in_public`), de-duplicated
     * once unknown ones are each sent as `REDACTED_LINT_NAME`.
     */
    lint_names: z
      .array(lintNameSchema)
      .transform((names) => [...new Set(names)]),
    /** The display mode when the review was sent. */
    display_mode: displayModeSchema.optional(),
  }),
  mcp_app_view_refreshed: z.object({
    trigger: refreshTriggerSchema,
    outcome: z.enum(['success', 'error']),
    /** The display mode when the refresh started. */
    display_mode: displayModeSchema.optional(),
  }),
  mcp_app_issue_selected: z.object({
    lint_name: lintNameSchema,
    category: categorySchema,
    severity: severitySchema,
    affected_count: count,
    /** Selection size after the toggle. */
    selected_count: count,
    /** Whether the issue is selected now. */
    selected: z.boolean(),
    display_mode: displayModeSchema.optional(),
  }),
} satisfies OwnEvents;

export type IssuesEvents = typeof issuesEvents;

// Compile-time check that the schema still matches the server's type.
type Assert<T extends true> = T;
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export type SchemaChecks = [
  Assert<
    Mutual<
      z.output<typeof refreshTriggerSchema>,
      McpAppsTelemetry.Issues.RefreshTrigger
    >
  >,
];
