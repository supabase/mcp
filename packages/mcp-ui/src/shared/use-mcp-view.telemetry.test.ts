import { act, renderHook } from '@testing-library/react';
import { useMcpView } from './use-mcp-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupHook,
  deliver,
  emit,
  hostChanges,
  testPicked,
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
      snapshot('mcp_app_link_requested', { destination: 'docs' });
      result.current.track('mcp_app_link_requested', { destination: 'docs' });

      expect(bodies(fetch).map((body) => body.distinct_id)).toEqual([
        'inst-1',
        'inst-2',
      ]);
    });

    it("sends the view's own events, checked against their schemas", () => {
      const fetch = stubFetch();
      const { result } = renderHook(() =>
        useMcpView<unknown, { test_picked: typeof testPicked }>('test-view', {
          view: 'issues',
          events: { test_picked: testPicked },
        })
      );
      deliver(opened('inst-1'));
      fetch.mockClear();

      result.current.track('test_picked', { kind: 'a', note: 'free text' } as {
        kind: 'a';
      });
      result.current.track('test_picked', { kind: 'b' as 'a' });
      result.current.track('mcp_app_link_requested', { destination: 'docs' });
      // @ts-expect-error Not a value of the event's schema.
      result.current.track('test_picked', { kind: 'c' });

      expect(
        bodies(fetch).map(({ event, properties: { kind, destination } }) => ({
          event,
          kind,
          destination,
        }))
      ).toEqual([
        { event: 'test_picked', kind: 'a' },
        { event: 'test_picked' },
        { event: 'mcp_app_link_requested', destination: 'docs' },
        { event: 'test_picked' },
      ]);
      expect(bodies(fetch)[0]!.properties).not.toHaveProperty('note');
    });

    it("sends no other view's events", () => {
      const fetch = stubFetch();
      const { result } = renderHook(() =>
        useMcpView<unknown>('test-view', { view: 'create_branch' })
      );
      deliver(opened('inst-1'));
      fetch.mockClear();

      // @ts-expect-error The issues view's event, which this view lacks.
      result.current.track('mcp_app_filter_changed', {
        type: 'all',
        cached: false,
      });
      // @ts-expect-error Likewise, through a snapshot.
      result.current.snapshotTrack()('mcp_app_issue_selected', {});
      expect(fetch).not.toHaveBeenCalled();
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

    describe('display mode', () => {
      const INLINE = {
        displayMode: 'inline',
        availableDisplayModes: ['inline', 'fullscreen'],
      };
      /** The events after the mount, with their own properties. */
      const events = (fetch: ReturnType<typeof vi.fn>) =>
        bodies(fetch)
          .filter((body) => body.event !== 'mcp_app_view_mounted')
          .map(({ event, properties }) => {
            const { from, to, source } = properties;
            return { event, from, to, source };
          });
      const expand = (result: {
        current: { display: { expand: () => Promise<void> } };
      }) => act(() => result.current.display.expand());

      it('tracks a change the host makes, such as on load, as the host', () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        view();
        deliver(opened('inst-1'));

        // Claude opens its side panel after the result (`preferredDisplayMode`).
        hostChanges({ displayMode: 'fullscreen' });
        hostChanges({ theme: 'dark' });
        hostChanges({ displayMode: 'inline' });
        expect(events(fetch)).toEqual([
          {
            event: 'mcp_app_display_mode_changed',
            from: 'inline',
            to: 'fullscreen',
            source: 'host',
          },
          {
            event: 'mcp_app_display_mode_changed',
            from: 'fullscreen',
            to: 'inline',
            source: 'host',
          },
        ]);
      });

      it('tracks no change for a view the host opens in fullscreen: the mount has the mode', () => {
        const fetch = stubFetch();
        sdk.hostContext = { ...INLINE, displayMode: 'fullscreen' };
        view();
        deliver(opened('inst-1'));
        hostChanges({ containerDimensions: { width: 600, height: 700 } });

        expect(bodies(fetch)).toEqual([
          expect.objectContaining({
            event: 'mcp_app_view_mounted',
            properties: expect.objectContaining({
              display_mode: 'fullscreen',
            }),
          }),
        ]);
      });

      it('tracks an expand once, by the button, when the host reports the mode after answering', async () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        const { result } = view();
        deliver(opened('inst-1'));

        await expand(result);
        hostChanges({ displayMode: 'fullscreen' });
        expect(sdk.app.requestDisplayMode).toHaveBeenCalledWith({
          mode: 'fullscreen',
        });
        expect(events(fetch)).toEqual([
          {
            event: 'mcp_app_display_mode_changed',
            from: 'inline',
            to: 'fullscreen',
            source: 'expand_button',
          },
        ]);
        expect(result.current.display.mode).toBe('fullscreen');
      });

      it('tracks a declined expand, and no change', async () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        sdk.answerDisplayMode = async () => ({ mode: 'inline' });
        const { result } = view();
        deliver(opened('inst-1'));

        await expand(result);
        const sent = bodies(fetch).filter(
          (body) => body.event !== 'mcp_app_view_mounted'
        );
        expect(sent.map((body) => body.event)).toEqual([
          'mcp_app_display_mode_declined',
        ]);
      });

      it('tracks nothing when the request fails', async () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        sdk.answerDisplayMode = async () => {
          throw new Error('Not supported');
        };
        const { result } = view();
        deliver(opened('inst-1'));

        // `expand` never rejects: the view stays as it is.
        await expand(result);
        expect(sdk.app.requestDisplayMode).toHaveBeenCalledOnce();
        expect(result.current.display.mode).toBe('inline');
        expect(events(fetch)).toEqual([]);
      });

      it('sends the display mode on a link request, as of the latest change', async () => {
        const fetch = stubFetch();
        sdk.hostContext = INLINE;
        const { result } = view({ openLinks: {} });
        deliver(opened('inst-1'));

        result.current.openLink?.('https://supabase.com/docs');
        // The host answers the expand, and has not reported it yet.
        await expand(result);
        result.current.openLink?.('https://supabase.com/docs');
        hostChanges({ displayMode: 'fullscreen' });
        hostChanges({ displayMode: 'inline' });
        result.current.openLink?.('https://supabase.com/docs');

        expect(
          bodies(fetch)
            .filter((body) => body.event === 'mcp_app_link_requested')
            .map((body) => body.properties.display_mode)
        ).toEqual(['inline', 'fullscreen', 'inline']);
      });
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
