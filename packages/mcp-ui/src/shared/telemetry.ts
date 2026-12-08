/**
 * Product events from the views, sent straight to PostHog when the embedder
 * configured it (the server then sends `readTelemetryConfig`'s `_meta` and
 * lets the views connect to the host). Payload-free: each event carries only
 * the properties enumerated below, so no prompt, SQL, table or schema name,
 * issue title or detail, project ref or URL can be sent. Fire-and-forget:
 * nothing waits on it and no failure reaches the view.
 */
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';

/** Each event's own properties. */
export type TelemetryEvents = {
  mcp_app_view_mounted: { display_mode?: string };
  mcp_app_followup_sent: {
    action: 'review_selected';
    outcome: 'sent' | 'refused' | 'invalid';
    selected_count: number;
    /**
     * The advisor lint names (e.g. `rls_disabled_in_public`), de-duplicated.
     * Unknown ones (not in `KNOWN_LINT_NAMES`) are sent as one
     * `REDACTED_LINT_NAME`.
     */
    lint_names: string[];
  };
  mcp_app_view_refreshed: {
    trigger: McpAppsTelemetry.RefreshTrigger;
    outcome: 'success' | 'error';
  };
  /** The user asked to open a link; not confirmation that the host did. */
  mcp_app_link_requested: { destination: LinkDestination };
  mcp_app_issue_selected: {
    /** `REDACTED_LINT_NAME` unless a known lint name (`KNOWN_LINT_NAMES`). */
    lint_name: string;
    category: string;
    severity: string;
    affected_count: number;
    /** Selection size after the toggle. */
    selected_count: number;
    /** Whether the issue is selected now. */
    selected: boolean;
  };
};

export type TelemetryEvent = keyof TelemetryEvents;

/** Sends a product event; a no-op unless telemetry is configured. */
export type Track = <E extends TelemetryEvent>(
  event: E,
  properties: TelemetryEvents[E]
) => void;

/**
 * Every property each event may send. Enforced at run time too, so an object
 * with extra fields (structural typing allows one) still sends only these.
 */
const EVENT_PROPERTIES: {
  [E in TelemetryEvent]: readonly (keyof TelemetryEvents[E])[];
} = {
  mcp_app_view_mounted: ['display_mode'],
  mcp_app_followup_sent: ['action', 'outcome', 'selected_count', 'lint_names'],
  mcp_app_view_refreshed: ['trigger', 'outcome'],
  mcp_app_link_requested: ['destination'],
  mcp_app_issue_selected: [
    'lint_name',
    'category',
    'severity',
    'affected_count',
    'selected_count',
    'selected',
  ],
};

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

const redactLint = (name: unknown) =>
  typeof name === 'string' && KNOWN_LINT_NAMES.has(name)
    ? name
    : REDACTED_LINT_NAME;

export type HostKind = 'claude' | 'chatgpt' | 'other';

/** The host family from its reported name (`app.getHostVersion()`). */
export function normalizeHost(name: string | undefined): HostKind {
  const lower = name?.toLowerCase() ?? '';
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('chatgpt') || lower.includes('openai')) return 'chatgpt';
  return 'other';
}

export type LinkDestination = 'studio' | 'docs' | 'other';

/**
 * Where a link the view opens goes, without the link itself: under the
 * dashboard URL is Studio, `supabase.com/docs` is the docs.
 */
export function linkDestination(
  url: string,
  dashboardUrl: string
): LinkDestination {
  const base = dashboardUrl.replace(/\/+$/, '');
  if (url.startsWith(base) && /^($|[/?#])/.test(url.slice(base.length))) {
    return 'studio';
  }
  try {
    const { hostname, pathname } = new URL(url);
    if (
      hostname === 'supabase.com' &&
      (pathname === '/docs' || pathname.startsWith('/docs/'))
    ) {
      return 'docs';
    }
  } catch {
    // Not a URL: other.
  }
  return 'other';
}

/** What every event from one view instance is sent with. */
export type TelemetryContext = {
  config: McpAppsTelemetry.Config;
  view: McpAppsTelemetry.View;
  /** The server-minted view instance ID: the event's `distinct_id`. */
  viewInstanceId: string;
  /** The host's name and version, as it reports them. */
  host?: { name?: string; version?: string };
};

export type CaptureOptions = {
  fetch?: typeof fetch;
  now?: () => Date;
};

/**
 * Sends `event` to PostHog's capture endpoint. Never throws and never
 * rejects: telemetry must not affect the view.
 */
export function capture<E extends TelemetryEvent>(
  context: TelemetryContext,
  event: E,
  properties: TelemetryEvents[E],
  {
    fetch: fetchImpl = globalThis.fetch,
    now = () => new Date(),
  }: CaptureOptions = {}
): void {
  try {
    const own: Record<string, unknown> = {};
    for (const key of EVENT_PROPERTIES[event]) {
      own[key as string] = properties[key];
    }
    // Lint names are sent only when known: see `KNOWN_LINT_NAMES`.
    if ('lint_name' in own) own.lint_name = redactLint(own.lint_name);
    if (Array.isArray(own.lint_names)) {
      own.lint_names = [...new Set(own.lint_names.map(redactLint))];
    }
    const body = JSON.stringify({
      api_key: context.config.posthogKey,
      event,
      distinct_id: context.viewInstanceId,
      timestamp: now().toISOString(),
      properties: {
        ...own,
        view: context.view,
        view_instance_id: context.viewInstanceId,
        host: normalizeHost(context.host?.name),
        host_name: context.host?.name,
        host_version: context.host?.version,
        $process_person_profile: false,
        $geoip_disable: true,
      },
    });
    fetchImpl(`${context.config.posthogHost}/i/v0/e/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      // The view's URL must not leave the sandbox as a referrer.
      referrerPolicy: 'no-referrer',
      body,
    }).catch(() => {});
  } catch {
    // Best effort: a failure to send is never the view's problem.
  }
}
