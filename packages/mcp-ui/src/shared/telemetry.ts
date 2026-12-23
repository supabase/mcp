/**
 * Product events from the views, sent straight to PostHog when the embedder
 * configured it (the server then sends `readTelemetryConfig`'s `_meta` and
 * lets the views connect to the host). Payload-free: each event carries only
 * the properties its schema declares (see `EventSchemas`), so no prompt, SQL,
 * table or schema name, title, project ref or URL can be sent.
 * Fire-and-forget: nothing waits on it and no failure reaches the view.
 *
 * Every event is declared in `telemetry-constants.ts`; a view passes its own to
 * `useMcpView`, which adds the general ones (`generalEvents`).
 */
import type { McpUiDisplayMode } from '@modelcontextprotocol/ext-apps';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import type { z } from 'zod';
import {
  type displayModeSchema,
  type EventSchemas,
  type GeneralEvents,
  generalEvents,
  type LinkDestination,
  type OwnEvents,
} from './telemetry-constants';

/** Every event a view with `Own` events sends. */
export type ViewEvents<Own extends OwnEvents = Record<never, never>> =
  GeneralEvents & Own;

/** The general events and the view's own. */
export function viewEvents<Own extends OwnEvents = Record<never, never>>(
  own?: Own
): ViewEvents<Own> {
  return { ...own, ...generalEvents } as ViewEvents<Own>;
}

/** Sends a product event; a no-op unless telemetry is configured. */
export type Track<Events extends EventSchemas = GeneralEvents> = <
  E extends keyof Events & string,
>(
  event: E,
  properties: z.input<Events[E]>
) => void;

// Compile-time check that the schema still matches the SDK type it mirrors.
type Assert<T extends true> = T;
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export type SchemaChecks = [
  Assert<Mutual<z.output<typeof displayModeSchema>, McpUiDisplayMode>>,
];

export type HostKind = 'claude' | 'chatgpt' | 'other';

/** The host family from its reported name (`app.getHostVersion()`). */
export function normalizeHost(name: string | undefined): HostKind {
  const lower = name?.toLowerCase() ?? '';
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('chatgpt') || lower.includes('openai')) return 'chatgpt';
  return 'other';
}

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
export type TelemetryContext<Events extends EventSchemas = GeneralEvents> = {
  /** The events the view sends (see `viewEvents`). */
  events: Events;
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
export function capture<
  Events extends EventSchemas,
  E extends keyof Events & string,
>(
  context: TelemetryContext<Events>,
  event: E,
  properties: z.input<Events[E]>,
  {
    fetch: fetchImpl = globalThis.fetch,
    now = () => new Date(),
  }: CaptureOptions = {}
): void {
  try {
    // An event the view doesn't declare is not sent at all.
    const schema = Object.hasOwn(context.events, event)
      ? context.events[event]
      : undefined;
    if (!schema) return;
    const values = properties as Record<string, unknown>;
    const own: Record<string, unknown> = {};
    for (const [key, property] of Object.entries(schema.shape)) {
      const parsed = property.safeParse(values[key]);
      if (parsed.success) own[key] = parsed.data;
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
        platform: 'mcp',
        $process_person_profile: false,
        $geoip_disable: true,
        // PostHog stores the request's IP unless the event carries its own.
        $ip: '0.0.0.0',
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
