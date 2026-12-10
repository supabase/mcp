import { VIEW_DATA_META_KEY } from '@supabase/mcp-server-supabase/apps-meta-keys';
import { renderHook } from '@testing-library/react';
import { readViewData } from './tool-result';
import { useMcpView } from './use-mcp-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupHook,
  deliver,
  text,
  view,
  viewWithTool,
} from './use-mcp-view.test-harness';
import { sdk } from './use-mcp-view.test-sdk';

vi.mock('@modelcontextprotocol/ext-apps/react', async () =>
  (await import('./use-mcp-view.test-sdk')).mockExtAppsReact()
);

afterEach(cleanupHook);

describe('useMcpView', () => {
  it('declares itself inline-only to the host', () => {
    view();
    expect(sdk.declared).toEqual({ availableDisplayModes: ['inline'] });
  });

  it('registers its tools once, before connecting', () => {
    const tools = () =>
      ['first_tool', 'second_tool'].map((name) => ({
        name,
        description: `The ${name}.`,
        handler: text('Done.'),
      }));
    const { rerender } = view({}, { tools });
    rerender();
    expect(sdk.log).toEqual([
      'registered first_tool',
      'registered second_tool',
      'connected',
    ]);
    expect(sdk.app.registerTool).toHaveBeenCalledWith(
      'first_tool',
      { description: 'The first_tool.' },
      expect.any(Function)
    );
  });

  it("calls the latest render's handler", async () => {
    const { rerender, call, registerTool } = viewWithTool({
      handler: text('First.'),
    });
    await expect(call()).resolves.toEqual({
      content: [{ type: 'text', text: 'First.' }],
    });

    rerender({ handler: text('Second.') });
    await expect(call()).resolves.toEqual({
      content: [{ type: 'text', text: 'Second.' }],
    });
    rerender({
      handler: async () => {
        throw new Error('Cannot.');
      },
    });
    await expect(call()).resolves.toEqual({
      content: [{ type: 'text', text: 'Cannot.' }],
      isError: true,
    });
    expect(registerTool).toHaveBeenCalledTimes(1);
  });

  it('disables a tool once a render says so, for good', () => {
    const { rerender, disable } = viewWithTool({ handler: text('Done.') });
    expect(disable()).not.toHaveBeenCalled();

    rerender({ handler: text('Done.'), disabled: true });
    expect(disable()).toHaveBeenCalledTimes(1);

    rerender({ handler: text('Done.'), disabled: true });
    rerender({ handler: text('Done.'), disabled: false });
    expect(disable()).toHaveBeenCalledTimes(1);
  });

  it('disables it on each app, as <StrictMode> creates two in development', () => {
    const { rerender } = renderHook(
      ({ disabled }) =>
        useMcpView<unknown>('test-view', {
          view: 'issues',
          tools: () => [
            {
              name: 'test_tool',
              description: 'The test tool.',
              handler: text('Done.'),
              disabled,
            },
          ],
        }),
      { initialProps: { disabled: false }, reactStrictMode: true }
    );
    const handles = sdk.apps.map(
      (app) => vi.mocked(app.registerTool).mock.results[0]!.value
    );
    expect(handles).toHaveLength(2);

    rerender({ disabled: true });
    for (const handle of handles)
      expect(handle.disable).toHaveBeenCalledTimes(1);
  });

  it('registers no tools for a view that declares none', () => {
    view();
    expect(sdk.app.registerTool).not.toHaveBeenCalled();
    expect(sdk.log).toEqual(['connected']);
  });

  it('reads the JSON text by default', () => {
    const { result } = view();
    deliver({ content: [{ type: 'text', text: '{"id":"abc"}' }] });
    expect(result.current.toolCall).toEqual({
      status: 'ready',
      data: { id: 'abc' },
    });
  });

  it('ignores _meta view data by default', () => {
    const { result } = view();
    deliver({
      content: [{ type: 'text', text: '{"id":"abc"}' }],
      _meta: { [VIEW_DATA_META_KEY]: { page: 1 } },
    });
    expect(result.current.toolCall).toEqual({
      status: 'ready',
      data: { id: 'abc' },
    });
  });

  it('uses the reader it is given', () => {
    const { result } = view({}, { read: readViewData });
    deliver({
      content: [{ type: 'text', text: 'Opened the issues view.' }],
      _meta: { [VIEW_DATA_META_KEY]: { page: 1 } },
    });
    expect(result.current.toolCall).toEqual({
      status: 'ready',
      data: { page: 1 },
    });
  });

  it('does not parse prose as JSON when a view-data result has no _meta', () => {
    const { result } = view({}, { read: readViewData });
    deliver({
      content: [{ type: 'text', text: 'Opened the issues view for the user.' }],
    });
    expect(result.current.toolCall).toEqual({
      status: 'ready',
      data: undefined,
    });
  });

  it('turns an error from the reader into the error state', () => {
    const { result } = view(
      {},
      {
        read: () => {
          throw new Error('Unreadable.');
        },
      }
    );
    deliver({ content: [{ type: 'text', text: 'x' }] });
    expect(result.current.toolCall).toEqual({
      status: 'error',
      message: 'Error: Unreadable.',
    });
  });

  it('offers no host actions the host lacks', () => {
    const { result } = view({});
    expect(result.current.app).not.toBeNull();
    expect(result.current.sendMessage).toBeUndefined();
    expect(result.current.updateModelContext).toBeUndefined();
    expect(result.current.callTool).toBeUndefined();
    expect(result.current.openLink).toBeUndefined();
  });

  it('sends messages through the message limits when the host takes them', async () => {
    const { result } = view({ message: { text: {} } });
    await result.current.sendMessage?.('Review\n\n\n\n\nthese');
    expect(sdk.app.sendMessage).toHaveBeenCalledWith({
      role: 'user',
      content: [{ type: 'text', text: 'Review\n\n\nthese' }],
    });
    await expect(
      result.current.sendMessage?.('a'.repeat(8001))
    ).rejects.toThrow(/8,000/);
  });

  it('updates the model context when the host accepts it', async () => {
    const { result } = view({ updateModelContext: { text: {} } });
    const params = { content: [{ type: 'text' as const, text: 'Selected' }] };
    await expect(result.current.updateModelContext?.(params)).resolves.toBe(
      undefined
    );
    expect(sdk.app.updateModelContext).toHaveBeenCalledWith(params);
  });

  it('updates and clears viewInstanceId across host tool results', async () => {
    const { result, rerender } = view({ serverTools: {} });
    /** The view instance ID a tool call from the view sends. */
    const viewInstanceId = async () => {
      await result.current.callTool?.('app_paginate_issues', {});
      const [request] = vi.mocked(sdk.app.callServerTool).mock.lastCall!;
      return request._meta?.['supabase.com/viewInstanceId'];
    };
    expect(await viewInstanceId()).toBeUndefined();

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 'inst-123' },
    });
    expect(await viewInstanceId()).toBe('inst-123');

    rerender();
    expect(await viewInstanceId()).toBe('inst-123');

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 'inst-456' },
    });
    expect(await viewInstanceId()).toBe('inst-456');

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
    });
    expect(await viewInstanceId()).toBeUndefined();

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 'inst-789' },
    });
    expect(await viewInstanceId()).toBe('inst-789');

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 42 },
    });
    expect(await viewInstanceId()).toBeUndefined();
  });

  it('names the view on every callTool request, and adds viewInstanceId when present', async () => {
    const { result } = view({ serverTools: {} });

    await result.current.callTool?.('app_paginate_issues', { type: 'all' });
    expect(sdk.app.callServerTool).toHaveBeenLastCalledWith({
      name: 'app_paginate_issues',
      arguments: { type: 'all' },
      _meta: { 'supabase.com/viewName': 'issues' },
    });

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
      _meta: { 'supabase.com/viewInstanceId': 'inst-123' },
    });
    await result.current.callTool?.('app_paginate_issues', { type: 'all' });
    expect(sdk.app.callServerTool).toHaveBeenLastCalledWith({
      name: 'app_paginate_issues',
      arguments: { type: 'all' },
      _meta: {
        'supabase.com/viewName': 'issues',
        'supabase.com/viewInstanceId': 'inst-123',
      },
    });

    deliver({
      content: [{ type: 'text', text: '{"ok":true}' }],
    });
    await result.current.callTool?.('app_paginate_issues', { type: 'all' });
    expect(sdk.app.callServerTool).toHaveBeenLastCalledWith({
      name: 'app_paginate_issues',
      arguments: { type: 'all' },
      _meta: { 'supabase.com/viewName': 'issues' },
    });
  });
});
