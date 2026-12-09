import type { IssueSummary } from '@supabase/mcp-server-supabase/show-issues';
import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import {
  capture,
  type TelemetryContext,
  type Track,
  type ViewEvents,
  viewEvents,
} from '../../shared/telemetry';
import { type IssuesEvents, issuesEvents, trackEffect } from './telemetry';

const CONTEXT: TelemetryContext<ViewEvents<IssuesEvents>> = {
  events: viewEvents(issuesEvents),
  config: { posthogHost: 'https://eu.i.posthog.com', posthogKey: 'phc_key' },
  view: 'issues',
  viewInstanceId: 'inst-1',
  host: { name: 'Claude', version: '1.2.3' },
};

type Event = keyof ViewEvents<IssuesEvents> & string;

const NOW = () => new Date('2026-01-02T03:04:05.000Z');

/** The parsed body of the fake fetch's only call. */
function sentBody(fetch: ReturnType<typeof vi.fn>) {
  expect(fetch).toHaveBeenCalledTimes(1);
  const [, init] = fetch.mock.calls[0]! as [string, RequestInit];
  return JSON.parse(init.body as string);
}

/** The event's own properties as sent: without the common ones. */
function sentOwn<E extends Event>(
  event: E,
  properties: z.input<ViewEvents<IssuesEvents>[E]>
) {
  const fetch = vi.fn().mockResolvedValue(new Response());
  capture(CONTEXT, event, properties, { fetch, now: NOW });
  const {
    view,
    view_instance_id,
    host,
    host_name,
    host_version,
    $process_person_profile,
    $geoip_disable,
    ...own
  } = sentBody(fetch).properties;
  return own;
}

/** A value the types forbid, as a host or server could still send. */
const unknown = (value: string) => value as never;

describe('issues events', () => {
  it('sends only the declared properties, whatever else the object has', () => {
    const fetch = vi.fn().mockResolvedValue(new Response());
    const properties = {
      lint_name: 'rls_disabled_in_public',
      category: 'security' as const,
      severity: 'critical' as const,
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
    expect(
      sentOwn('mcp_app_issue_selected', {
        lint_name: 'unindexed_foreign_keys',
        category: 'performance',
        severity: 'warning',
        affected_count: 1,
        selected_count: 1,
        selected: true,
      }).lint_name
    ).toBe('unindexed_foreign_keys');
  });

  it('redacts an unknown lint name, which may name a table', () => {
    const properties = sentOwn('mcp_app_issue_selected', {
      lint_name: 'custom_check_public.secret_table',
      category: 'security',
      severity: 'critical',
      affected_count: 1,
      selected_count: 1,
      selected: true,
    });
    expect(properties.lint_name).toBe('<redacted>');
    expect(properties.selected_count).toBe(1);
    expect(JSON.stringify(properties)).not.toMatch(/secret_table/);
  });

  it('redacts the unknown lint names of a review, once', () => {
    const properties = sentOwn('mcp_app_followup_sent', {
      action: 'review_selected',
      outcome: 'sent',
      selected_count: 4,
      lint_names: [
        'rls_disabled_in_public',
        'custom_check_public.secret_table',
        'pitr_not_enabled',
        'another_custom.table',
      ],
    });
    expect(properties.lint_names).toEqual([
      'rls_disabled_in_public',
      '<redacted>',
      'pitr_not_enabled',
    ]);
    expect(properties.selected_count).toBe(4);
  });

  it('sends a filter change, and drops a type or cached it does not know', () => {
    expect(
      sentOwn('mcp_app_filter_changed', { type: 'health', cached: false })
    ).toStrictEqual({ type: 'health', cached: false });
    expect(
      sentOwn('mcp_app_filter_changed', {
        type: unknown('public.secret_table'),
        cached: unknown('yes'),
      })
    ).toStrictEqual({});
  });

  it('sends an opened detail with a known lint name, category and severity only', () => {
    const properties = {
      lint_name: 'rls_disabled_in_public',
      category: 'security' as const,
      severity: 'warning' as const,
      // Structural typing lets these through a variable; they must not leave.
      description: 'Table public.secret_table has RLS disabled',
      affected: [{ resource: { schema: 'public', name: 'secret_table' } }],
    };
    expect(sentOwn('mcp_app_issue_detail_opened', properties)).toStrictEqual({
      lint_name: 'rls_disabled_in_public',
      category: 'security',
      severity: 'warning',
    });
  });

  it('redacts an unknown lint name on an opened detail, and drops an unknown category or severity', () => {
    const sent = sentOwn('mcp_app_issue_detail_opened', {
      lint_name: 'custom_check_public.secret_table',
      category: unknown('public'),
      severity: unknown('secret_table'),
    });
    expect(sent).toStrictEqual({ lint_name: '<redacted>' });
  });

  it('sends the action and display mode of a review, and drops unknown ones', () => {
    const review = {
      outcome: 'sent' as const,
      selected_count: 1,
      lint_names: ['pitr_not_enabled'],
    };
    expect(
      sentOwn('mcp_app_followup_sent', {
        ...review,
        action: 'review_selected',
        display_mode: 'fullscreen',
      })
    ).toStrictEqual({
      ...review,
      action: 'review_selected',
      display_mode: 'fullscreen',
    });
    expect(
      sentOwn('mcp_app_followup_sent', {
        ...review,
        action: unknown('review_everything'),
        display_mode: unknown('sidebar'),
      })
    ).toStrictEqual(review);
  });

  it.each([
    ['mcp_app_view_refreshed', { trigger: 'user', outcome: 'success' }],
    [
      'mcp_app_issue_selected',
      {
        lint_name: 'unindexed_foreign_keys',
        category: 'performance',
        severity: 'warning',
        affected_count: 1,
        selected_count: 1,
        selected: true,
      },
    ],
  ] as const)('%s sends a known display mode only', (event, properties) => {
    const send = (display_mode: string) =>
      sentOwn(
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

  it('drops an unknown category, severity or selected on a selection', () => {
    const sent = sentOwn('mcp_app_issue_selected', {
      lint_name: 'unindexed_foreign_keys',
      category: unknown('public'),
      severity: unknown('secret_table'),
      affected_count: 1,
      selected_count: 1,
      selected: unknown('true'),
    });
    expect(sent).toStrictEqual({
      lint_name: 'unindexed_foreign_keys',
      affected_count: 1,
      selected_count: 1,
    });
  });

  it('types each event against its own schema', () => {
    const track: Track<ViewEvents<IssuesEvents>> = () => {};
    track('mcp_app_filter_changed', { type: 'security', cached: true });
    // @ts-expect-error A filter is a category or `all`, not a severity.
    track('mcp_app_filter_changed', { type: 'critical', cached: true });
    // @ts-expect-error `type` is the filter's; a detail has a `category`.
    track('mcp_app_issue_detail_opened', { lint_name: 'x', type: 'all' });
  });
});

describe('trackEffect', () => {
  const issue: IssueSummary = {
    id: 'rls_disabled_in_public',
    category: 'security',
    title: 'RLS disabled in public',
    severity: 'critical',
    affected_count: 3,
  };
  const tracked = (effect: Parameters<typeof trackEffect>[1]) => {
    const track = vi.fn();
    trackEffect(track, effect);
    return track.mock.calls;
  };

  it('tracks a toggle with the issue fields and the selection after it', () => {
    expect(
      tracked({
        type: 'trackIssueToggle',
        issue,
        selected: false,
        selectedCount: 2,
      })
    ).toEqual([
      [
        'mcp_app_issue_selected',
        {
          lint_name: 'rls_disabled_in_public',
          category: 'security',
          severity: 'critical',
          affected_count: 3,
          selected_count: 2,
          selected: false,
        },
      ],
    ]);
  });

  it('tracks an opened detail with the issue fields only', () => {
    expect(tracked({ type: 'trackDetailOpen', issue })).toEqual([
      [
        'mcp_app_issue_detail_opened',
        {
          lint_name: 'rls_disabled_in_public',
          category: 'security',
          severity: 'critical',
        },
      ],
    ]);
  });

  it('tracks a filter change, and whether its list was cached', () => {
    expect(
      tracked({ type: 'trackFilterChange', filter: 'health', cached: true })
    ).toEqual([['mcp_app_filter_changed', { type: 'health', cached: true }]]);
  });
});
