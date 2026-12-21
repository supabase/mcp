/**
 * Product events from the views, sent straight to PostHog when the embedder
 * configured it (the server then sends `readTelemetryConfig`'s `_meta` and
 * lets the views connect to the host). Payload-free: each event carries only
 * the properties its schema declares (see `EventSchemas`), so no prompt, SQL,
 * table or schema name, title, project ref or URL can be sent.
 * Fire-and-forget: nothing waits on it and no failure reaches the view.
 *
 * Each view declares its own events next to its code and passes them to
 * `useMcpView`, which adds the general ones (`generalEvents`).
 */
import type { McpUiDisplayMode } from '@modelcontextprotocol/ext-apps';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import { z } from 'zod';

/**
 * A view's events, each with the schema of its own properties. Only the
 * properties a schema declares are sent, each only when its schema parses the
 * value (as the schema's output); a value it doesn't parse (a host's or
 * server's that the types don't know) is left out, so it can't carry free
 * text. The same property name can mean something else in another event.
 */
export type EventSchemas = Readonly<Record<string, z.ZodObject>>;

export const displayModeSchema = z.enum(['inline', 'fullscreen', 'pip']);
/**
 * What changed a view's display mode: its expand button (the only request a
 * view makes), or the host by itself, on load (Claude's
 * `preferredDisplayMode`, ChatGPT's `openai/ui` list) or from its own controls.
 */
const displayModeSourceSchema = z.enum(['expand_button', 'host']);
export type DisplayModeSource = z.output<typeof displayModeSourceSchema>;
const linkDestinationSchema = z.enum(['studio', 'docs', 'other']);

/** The events every view has, all sent by `useMcpView`. */
export const generalEvents = {
  mcp_app_view_exposed: z.object({
    display_mode: displayModeSchema.optional(),
  }),
  /**
   * The host shows the view in a new mode. Not sent for the mode the view
   * opens in, which `mcp_app_view_exposed` carries.
   */
  mcp_app_display_mode_updated: z.object({
    from: displayModeSchema,
    to: displayModeSchema,
    source: displayModeSourceSchema,
  }),
  /** The expand button's request came back with the mode unchanged. */
  mcp_app_display_mode_update_failed: z.object({}),
  /** The user asked to open a link; not confirmation that the host did. */
  mcp_app_link_clicked: z.object({
    destination: linkDestinationSchema,
    display_mode: displayModeSchema.optional(),
  }),
} satisfies EventSchemas;

export type GeneralEvents = typeof generalEvents;

/** A view's own events: any but the general ones, which it always has. */
export type OwnEvents = EventSchemas &
  Partial<Record<keyof GeneralEvents, never>>;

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

export type LinkDestination = z.output<typeof linkDestinationSchema>;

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
