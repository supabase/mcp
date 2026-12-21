import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  capture,
  linkDestination,
  normalizeHost,
  type TelemetryContext,
  viewEvents,
} from './telemetry';
import { type EventSchemas, generalEvents } from './telemetry-constants';

const CONTEXT: TelemetryContext = {
  events: generalEvents,
  config: { posthogHost: 'https://eu.i.posthog.com', posthogKey: 'phc_key' },
  view: 'create_project',
  viewInstanceId: 'inst-1',
  host: { name: 'Claude', version: '1.2.3' },
};

const NOW = () => new Date('2026-01-02T03:04:05.000Z');

/** The parsed body of the fake fetch's only call. */
function sentBody(fetch: ReturnType<typeof vi.fn>) {
  expect(fetch).toHaveBeenCalledTimes(1);
  const [, init] = fetch.mock.calls[0]! as [string, RequestInit];
  return JSON.parse(init.body as string);
}

/** The event's own properties as sent: without the common ones. */
function sentOwn<Events extends EventSchemas, E extends keyof Events & string>(
  context: TelemetryContext<Events>,
  event: E,
  properties: z.input<Events[E]>
) {
  const fetch = vi.fn().mockResolvedValue(new Response());
  capture(context, event, properties, { fetch, now: NOW });
  const {
    view,
    view_instance_id,
    host,
    host_name,
    host_version,
    platform,
    $process_person_profile,
    $geoip_disable,
    $ip,
    ...own
  } = sentBody(fetch).properties;
  return own;
}

/** A value the types forbid, as a host or server could still send. */
const unknown = (value: string) => value as never;

describe('capture', () => {
  it('posts the event to the PostHog capture endpoint', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    capture(
      CONTEXT,
      'mcp_app_link_clicked',
      { destination: 'docs', display_mode: 'inline' },
      { fetch, now: NOW }
    );

    expect(fetch).toHaveBeenCalledWith('https://eu.i.posthog.com/i/v0/e/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      referrerPolicy: 'no-referrer',
      body: expect.any(String),
    });
    expect(sentBody(fetch)).toStrictEqual({
      api_key: 'phc_key',
      event: 'mcp_app_link_clicked',
      distinct_id: 'inst-1',
      timestamp: '2026-01-02T03:04:05.000Z',
      properties: {
        destination: 'docs',
        display_mode: 'inline',
        view: 'create_project',
        view_instance_id: 'inst-1',
        host: 'claude',
        host_name: 'Claude',
        host_version: '1.2.3',
        platform: 'mcp',
        $process_person_profile: false,
        $geoip_disable: true,
        $ip: '0.0.0.0',
      },
    });
  });

  it('sends only the declared properties, whatever else the object has', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    const properties = {
      destination: 'studio' as const,
      // Structural typing lets these through a variable; they must not leave.
      url: 'https://supabase.com/dashboard/project/abcdefghijklmnopqrst',
      project_ref: 'abcdefghijklmnopqrst',
    };
    capture(CONTEXT, 'mcp_app_link_clicked', properties, {
      fetch,
      now: NOW,
    });

    const body = sentBody(fetch);
    expect(Object.keys(body).sort()).toEqual([
      'api_key',
      'distinct_id',
      'event',
      'properties',
      'timestamp',
    ]);
    expect(Object.keys(body.properties).sort()).toEqual(
      [
        'destination',
        'view',
        'view_instance_id',
        'host',
        'host_name',
        'host_version',
        'platform',
        '$process_person_profile',
        '$geoip_disable',
        '$ip',
      ].sort()
    );
    expect(JSON.stringify(body)).not.toMatch(/abcdefghij|https:/);
  });

  it('sends nothing for an event the view does not declare', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    capture(
      CONTEXT,
      'mcp_app_other_view_event' as 'mcp_app_link_clicked',
      { destination: 'docs' },
      { fetch, now: NOW }
    );
    capture(
      CONTEXT,
      'toString' as 'mcp_app_link_clicked',
      { destination: 'docs' },
      { fetch, now: NOW }
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('checks each property against its own event: one name can allow different values', () => {
    const context = {
      ...CONTEXT,
      events: viewEvents({
        test_shape_picked: z.object({ kind: z.enum(['circle', 'square']) }),
        test_color_picked: z.object({ kind: z.enum(['red', 'blue']) }),
      }),
    };
    expect(sentOwn(context, 'test_shape_picked', { kind: 'circle' })).toEqual({
      kind: 'circle',
    });
    expect(sentOwn(context, 'test_color_picked', { kind: 'red' })).toEqual({
      kind: 'red',
    });
    expect(
      sentOwn(context, 'test_shape_picked', { kind: unknown('red') })
    ).toStrictEqual({});
    expect(
      sentOwn(context, 'test_color_picked', { kind: unknown('circle') })
    ).toStrictEqual({});
    // @ts-expect-error A color is not a shape.
    sentOwn(context, 'test_shape_picked', { kind: 'red' });
  });

  it('sends what a property schema outputs', () => {
    const context = {
      ...CONTEXT,
      events: viewEvents({
        test_named: z.object({
          name: z
            .string()
            .catch('<other>')
            .transform((name) => (name === 'known' ? name : '<other>')),
        }),
      }),
    };
    expect(sentOwn(context, 'test_named', { name: 'known' })).toEqual({
      name: 'known',
    });
    expect(sentOwn(context, 'test_named', { name: 'free text' })).toEqual({
      name: '<other>',
    });
  });

  it('keeps the general events when a view adds its own', () => {
    const events = viewEvents({ test_event: z.object({}) });
    expect(Object.keys(events).sort()).toEqual(
      [...Object.keys(generalEvents), 'test_event'].sort()
    );
    // @ts-expect-error A view can't redeclare a general event.
    viewEvents({ mcp_app_view_exposed: z.object({}) });
  });

  describe('general events', () => {
    it('sends a display mode change, and drops a mode or source it does not know', () => {
      expect(
        sentOwn(CONTEXT, 'mcp_app_display_mode_updated', {
          from: 'inline',
          to: 'fullscreen',
          source: 'expand_button',
        })
      ).toStrictEqual({
        from: 'inline',
        to: 'fullscreen',
        source: 'expand_button',
      });
      expect(
        sentOwn(CONTEXT, 'mcp_app_display_mode_updated', {
          from: unknown('sidebar'),
          to: 'pip',
          source: unknown('auto_request'),
        })
      ).toStrictEqual({ to: 'pip' });
    });

    it('sends a declined expand with no properties of its own', () => {
      expect(
        sentOwn(CONTEXT, 'mcp_app_display_mode_update_failed', {
          // Structural typing could let one through a variable.
          ...({ mode: 'inline' } as unknown as Record<string, never>),
        })
      ).toStrictEqual({});
    });

    it('drops a link destination it does not know', () => {
      expect(
        sentOwn(CONTEXT, 'mcp_app_link_clicked', {
          destination: unknown('https://example.com/secret'),
        })
      ).toStrictEqual({});
    });

    it.each([
      ['mcp_app_view_exposed', {}],
      ['mcp_app_link_clicked', { destination: 'docs' }],
    ] as const)('%s sends a known display mode only', (event, properties) => {
      const send = (display_mode: string) =>
        sentOwn(
          CONTEXT,
          event,
          // Each of these events has the same optional `display_mode`.
          {
            ...properties,
            display_mode: unknown(display_mode),
          } as never
        );
      expect(send('fullscreen')).toStrictEqual({
        ...properties,
        display_mode: 'fullscreen',
      });
      expect(send('inline').display_mode).toBe('inline');
      expect(send('pip').display_mode).toBe('pip');
      expect(send('Claude side panel')).toStrictEqual(properties);
    });
  });

  it('omits an unknown host name and version, as "other"', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    capture(
      { ...CONTEXT, host: undefined },
      'mcp_app_view_exposed',
      {},
      { fetch, now: NOW }
    );

    const { properties } = sentBody(fetch);
    expect(properties.host).toBe('other');
    expect(properties).not.toHaveProperty('host_name');
    expect(properties).not.toHaveProperty('host_version');
    expect(properties).not.toHaveProperty('display_mode');
  });

  it('swallows a rejected fetch', async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    expect(() =>
      capture(
        CONTEXT,
        'mcp_app_link_clicked',
        { destination: 'docs' },
        { fetch }
      )
    ).not.toThrow();
    // An unhandled rejection would fail the run.
    await new Promise((resolve) => setTimeout(resolve));
  });

  it('swallows a fetch that throws synchronously', () => {
    const fetch = vi.fn(() => {
      throw new Error('CSP');
    });
    expect(() =>
      capture(
        CONTEXT,
        'mcp_app_link_clicked',
        { destination: 'docs' },
        { fetch: fetch as unknown as typeof globalThis.fetch }
      )
    ).not.toThrow();
  });
});

describe('normalizeHost', () => {
  it.each([
    ['Claude', 'claude'],
    ['claude-ai', 'claude'],
    ['ChatGPT', 'chatgpt'],
    ['openai-mcp', 'chatgpt'],
    ['mcp-inspector', 'other'],
    [undefined, 'other'],
    ['', 'other'],
  ])('%s is %s', (name, kind) => {
    expect(normalizeHost(name)).toBe(kind);
  });
});

describe('linkDestination', () => {
  const DASHBOARD = 'https://supabase.com/dashboard';

  it.each([
    [`${DASHBOARD}/project/abc`, 'studio'],
    [DASHBOARD, 'studio'],
    [`${DASHBOARD}?x=1`, 'studio'],
    ['https://supabase.com/dashboard-other', 'other'],
    ['https://supabase.com/docs/guides/database', 'docs'],
    ['https://supabase.com/docs', 'docs'],
    ['https://supabase.com/docsearch', 'other'],
    ['https://example.com/docs', 'other'],
    ['https://supabase.com/pricing', 'other'],
    ['not a url', 'other'],
  ])('%s is %s', (url, destination) => {
    expect(linkDestination(url, DASHBOARD)).toBe(destination);
  });

  it('uses the configured dashboard URL', () => {
    expect(
      linkDestination(
        'https://supabase.green/dashboard/project/abc',
        'https://supabase.green/dashboard/'
      )
    ).toBe('studio');
    expect(
      linkDestination(
        'https://supabase.com/dashboard/project/abc',
        'https://supabase.green/dashboard'
      )
    ).toBe('other');
  });
});
