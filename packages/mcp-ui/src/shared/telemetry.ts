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
    /** The advisor lint names (e.g. `rls_disabled_in_public`), de-duplicated. */
    lint_names: string[];
  };
  mcp_app_view_refreshed: {
    trigger: McpAppsTelemetry.RefreshTrigger;
    outcome: 'success' | 'error';
  };
  /** The user asked to open a link; not confirmation that the host did. */
  mcp_app_link_requested: { destination: LinkDestination };
  mcp_app_issue_selected: {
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
      body,
    }).catch(() => {});
  } catch {
    // Best effort: a failure to send is never the view's problem.
  }
}
