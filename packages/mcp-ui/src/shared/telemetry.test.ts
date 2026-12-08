import { describe, expect, it, vi } from 'vitest';
import {
  capture,
  linkDestination,
  normalizeHost,
  type TelemetryContext,
} from './telemetry';

const CONTEXT: TelemetryContext = {
  config: { posthogHost: 'https://eu.i.posthog.com', posthogKey: 'phc_key' },
  view: 'issues',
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

describe('capture', () => {
  it('posts the event to the PostHog capture endpoint', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    capture(
      CONTEXT,
      'mcp_app_view_refreshed',
      { trigger: 'user', outcome: 'success' },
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
      event: 'mcp_app_view_refreshed',
      distinct_id: 'inst-1',
      timestamp: '2026-01-02T03:04:05.000Z',
      properties: {
        trigger: 'user',
        outcome: 'success',
        view: 'issues',
        view_instance_id: 'inst-1',
        host: 'claude',
        host_name: 'Claude',
        host_version: '1.2.3',
        $process_person_profile: false,
        $geoip_disable: true,
      },
    });
  });

  it('sends only the enumerated properties, whatever else the object has', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    const properties = {
      lint_name: 'rls_disabled_in_public',
      category: 'security',
      severity: 'critical',
      affected_count: 2,
      selected_count: 1,
      selected: true,
      // Structural typing lets these through a variable; they must not leave.
      title: 'Table public.secret_table has RLS disabled',
      project_ref: 'abcdefghijklmnopqrst',
      url: 'https://supabase.com/dashboard/project/abcdefghijklmnopqrst',
    };
    capture(CONTEXT, 'mcp_app_issue_selected', properties, {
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
        'lint_name',
        'category',
        'severity',
        'affected_count',
        'selected_count',
        'selected',
        'view',
        'view_instance_id',
        'host',
        'host_name',
        'host_version',
        '$process_person_profile',
        '$geoip_disable',
      ].sort()
    );
    expect(JSON.stringify(body)).not.toMatch(/secret_table|abcdefghij|https:/);
  });

  it('sends a known lint name', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    capture(
      CONTEXT,
      'mcp_app_issue_selected',
      {
        lint_name: 'unindexed_foreign_keys',
        category: 'performance',
        severity: 'warning',
        affected_count: 1,
        selected_count: 1,
        selected: true,
      },
      { fetch, now: NOW }
    );

    expect(sentBody(fetch).properties.lint_name).toBe('unindexed_foreign_keys');
  });

  it('redacts an unknown lint name, which may name a table', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    capture(
      CONTEXT,
      'mcp_app_issue_selected',
      {
        lint_name: 'custom_check_public.secret_table',
        category: 'security',
        severity: 'critical',
        affected_count: 1,
        selected_count: 1,
        selected: true,
      },
      { fetch, now: NOW }
    );

    const { properties } = sentBody(fetch);
    expect(properties.lint_name).toBe('<redacted>');
    expect(properties.selected_count).toBe(1);
    expect(JSON.stringify(properties)).not.toMatch(/secret_table/);
  });

  it('redacts the unknown lint names of a review, once', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    capture(
      CONTEXT,
      'mcp_app_followup_sent',
      {
        action: 'review_selected',
        outcome: 'sent',
        selected_count: 4,
        lint_names: [
          'rls_disabled_in_public',
          'custom_check_public.secret_table',
          'pitr_not_enabled',
          'another_custom.table',
        ],
      },
      { fetch, now: NOW }
    );

    const { properties } = sentBody(fetch);
    expect(properties.lint_names).toEqual([
      'rls_disabled_in_public',
      '<redacted>',
      'pitr_not_enabled',
    ]);
    expect(properties.selected_count).toBe(4);
  });

  it('omits an unknown host name and version, as "other"', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    capture(
      { ...CONTEXT, host: undefined },
      'mcp_app_view_mounted',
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
        'mcp_app_link_requested',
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
        'mcp_app_link_requested',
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
