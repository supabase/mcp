import type {
  App,
  AppEventMap,
  McpUiHostCapabilities,
} from '@modelcontextprotocol/ext-apps';
import { act, cleanup, renderHook } from '@testing-library/react';
import { vi } from 'vitest';
import { z } from 'zod';
import type { McpViewOptions } from './use-mcp-view';
import { useMcpView } from './use-mcp-view';
import { sdk, resetSdk } from './use-mcp-view.test-sdk';
import type { McpViewTool } from './use-view-tools';

export type ToolResult = AppEventMap['toolresult'];

/** A view's own event, for the tests of `events`. */
export const testPicked = z.object({ kind: z.enum(['a']) });

export function view(
  capabilities: McpUiHostCapabilities = {},
  options: Omit<McpViewOptions<unknown>, 'view'> = {}
) {
  sdk.capabilities = capabilities;
  return renderHook(() =>
    useMcpView<unknown>('test-view', { view: 'issues', ...options })
  );
}

/** The host sends `app` an event, which the SDK passes to each listener. */
export function emit<K extends keyof AppEventMap>(
  app: App,
  event: K,
  params: AppEventMap[K]
) {
  const { listeners } = app as unknown as {
    listeners: Map<string, Set<(params: unknown) => void>>;
  };
  for (const listener of [...(listeners.get(event) ?? [])]) listener(params);
}

export const deliver = (result: ToolResult) =>
  act(() => emit(sdk.app, 'toolresult', result));

/**
 * A host notification carrying only the changed fields. Like the SDK's `App`,
 * it merges them into a new `getHostContext()` object, then calls the
 * listeners.
 */
export const hostChanges = (changed: object) =>
  act(() => {
    sdk.hostContext = { ...(sdk.hostContext as object), ...changed };
    emit(sdk.app, 'hostcontextchanged', changed as never);
  });

/** A view whose one tool, as of each render, is `test_tool` with these props. */
export function viewWithTool(
  initialProps: Omit<McpViewTool, 'name' | 'description'>
) {
  const hook = renderHook(
    (props) =>
      useMcpView<unknown>('test-view', {
        view: 'issues',
        tools: () => [
          { name: 'test_tool', description: 'The test tool.', ...props },
        ],
      }),
    { initialProps }
  );
  const registerTool = vi.mocked(sdk.app.registerTool);
  return {
    ...hook,
    registerTool,
    /** The model calls the tool, through the app. */
    call: () => (registerTool.mock.calls[0]![2] as () => Promise<unknown>)(),
    /** The app registration's `disable`. */
    disable: () => registerTool.mock.results[0]!.value.disable,
  };
}

export const text = (value: string) => async () => value;

/** For `afterEach`. */
export function cleanupHook() {
  cleanup();
  vi.unstubAllGlobals();
  resetSdk();
}
