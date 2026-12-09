import { renderHook } from '@testing-library/react';
import { useMcpView } from './use-mcp-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupHook,
  deliver,
  emit,
  text,
  type ToolResult,
  view,
} from './use-mcp-view.test-harness';
import { sdk } from './use-mcp-view.test-sdk';

vi.mock('@modelcontextprotocol/ext-apps/react', async () =>
  (await import('./use-mcp-view.test-sdk')).mockExtAppsReact()
);

afterEach(cleanupHook);

describe('useMcpView', () => {
  describe('telemetry', () => {
    const CONFIG = {
      posthogHost: 'https://eu.i.posthog.com',
      posthogKey: 'phc_key',
    };

    /** A result opening view instance `id`, with telemetry unless `config` is null. */
    const opened = (id?: string, config: unknown = CONFIG): ToolResult => ({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: {
        ...(id && { 'supabase.com/viewInstanceId': id }),
        ...(config !== null && { 'supabase.com/telemetry': config }),
      },
    });

    function stubFetch() {
      const fetch = vi.fn().mockResolvedValue(new Response());
      vi.stubGlobal('fetch', fetch);
      return fetch;
    }

    /** Each sent event's body. */
    const bodies = (fetch: ReturnType<typeof vi.fn>) =>
      fetch.mock.calls.map(
        ([, init]) =>
          JSON.parse((init as RequestInit).body as string) as {
            event: string;
            distinct_id: string;
            properties: Record<string, unknown>;
          }
      );

    it('sends nothing without the telemetry config', () => {
      const fetch = stubFetch();
      const { result } = view({ openLinks: {} });
      deliver(opened('inst-1', null));
      result.current.track('mcp_app_link_requested', { destination: 'docs' });
      result.current.openLink?.('https://supabase.com/docs');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('sends nothing without a view instance ID', () => {
      const fetch = stubFetch();
      const { result } = view();
      deliver(opened(undefined));
      result.current.track('mcp_app_link_requested', { destination: 'docs' });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('sends nothing for an error result', () => {
      const fetch = stubFetch();
      view();
      deliver({ ...opened('inst-1'), isError: true });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('tracks the mount once per view instance, under <StrictMode> and across renders', () => {
      const fetch = stubFetch();
      sdk.hostContext = { displayMode: 'inline' };
      const { result, rerender } = renderHook(
        () => useMcpView<unknown>('test-view', { view: 'create_branch' }),
        { reactStrictMode: true }
      );
      const track = result.current.track;

      deliver(opened('inst-1'));
      rerender();
      deliver(opened('inst-1'));
      rerender();
      expect(bodies(fetch)).toEqual([
        expect.objectContaining({
          event: 'mcp_app_view_mounted',
          distinct_id: 'inst-1',
          properties: expect.objectContaining({
            display_mode: 'inline',
            view: 'create_branch',
            view_instance_id: 'inst-1',
            host: 'chatgpt',
            host_name: 'ChatGPT',
            host_version: '9.9',
          }),
        }),
      ]);

      deliver(opened('inst-2'));
      expect(bodies(fetch).map((body) => body.distinct_id)).toEqual([
        'inst-1',
        'inst-2',
      ]);
      expect(result.current.track).toBe(track);
    });

    it('tracks the display mode when the result comes before the host context', () => {
      const fetch = stubFetch();
      sdk.hostContext = { displayMode: 'inline' };
      // The result is in state in the same render as the app, before the
      // host context is.
      sdk.afterCreate = (app) => emit(app, 'toolresult', opened('inst-1'));
      view();

      expect(bodies(fetch)).toEqual([
        expect.objectContaining({
          event: 'mcp_app_view_mounted',
          properties: expect.objectContaining({ display_mode: 'inline' }),
        }),
      ]);
    });

    it('sends the PostHog config from the latest result', () => {
      const fetch = stubFetch();
      view();
      deliver(
        opened('inst-1', { ...CONFIG, posthogHost: 'https://a.example/' })
      );
      deliver(
        opened('inst-2', { ...CONFIG, posthogHost: 'https://b.example' })
      );
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        'https://a.example/i/v0/e/',
        'https://b.example/i/v0/e/',
      ]);
    });

    it('keeps a snapshot track on its view instance after a newer result', () => {
      const fetch = stubFetch();
      const { result } = view();
      deliver(opened('inst-1'));
      const snapshotTrack = result.current.snapshotTrack;
      const snapshot = snapshotTrack();

      deliver(opened('inst-2'));
      expect(result.current.snapshotTrack).toBe(snapshotTrack);
      fetch.mockClear();
      snapshot('mcp_app_view_refreshed', {
        trigger: 'user',
        outcome: 'success',
      });
      result.current.track('mcp_app_view_refreshed', {
        trigger: 'user',
        outcome: 'success',
      });

      expect(bodies(fetch).map((body) => body.distinct_id)).toEqual([
        'inst-1',
        'inst-2',
      ]);
    });

    it('tracks where a requested link goes, never the link', () => {
      const fetch = stubFetch();
      const { result } = view({ openLinks: {} });
      deliver({
        ...opened('inst-1'),
        _meta: {
          ...opened('inst-1')._meta,
          'supabase.com/dashboardUrl': 'https://supabase.green/dashboard',
        },
      });
      fetch.mockClear();

      for (const url of [
        'https://supabase.green/dashboard/project/abcdefghijklmnopqrst',
        'https://supabase.com/docs/guides/database/postgres/row-level-security',
        'https://example.com/elsewhere',
      ]) {
        result.current.openLink?.(url);
      }

      expect(sdk.app.openLink).toHaveBeenCalledTimes(3);
      const sent = bodies(fetch);
      expect(sent.map((body) => body.event)).toEqual([
        'mcp_app_link_requested',
        'mcp_app_link_requested',
        'mcp_app_link_requested',
      ]);
      expect(sent.map((body) => body.properties.destination)).toEqual([
        'studio',
        'docs',
        'other',
      ]);
      expect(JSON.stringify(sent)).not.toMatch(
        /abcdefghij|row-level|example\.com/
      );
    });

    it('keeps the view working when sending fails', () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          throw new Error('Blocked by CSP');
        })
      );
      const { result } = view({ openLinks: {} });
      deliver(opened('inst-1'));
      expect(result.current.toolCall).toEqual({
        status: 'ready',
        data: { ok: true },
      });
      expect(() =>
        result.current.openLink?.('https://supabase.com/docs')
      ).not.toThrow();
      expect(sdk.app.openLink).toHaveBeenCalledTimes(1);
    });
  });
});
