import type {
  App,
  McpUiHostCapabilities,
} from '@modelcontextprotocol/ext-apps';
import { act, cleanup, renderHook } from '@testing-library/react';
import { vi } from 'vitest';
import type { McpViewOptions } from './use-mcp-view';
import { useMcpView } from './use-mcp-view';
import { sdk, resetSdk } from './use-mcp-view.test-sdk';
import type { McpViewTool } from './use-view-tools';

export type ToolResult = Parameters<NonNullable<App['ontoolresult']>>[0];

export function view(
  capabilities: McpUiHostCapabilities = {},
  options: Omit<McpViewOptions<unknown>, 'view'> = {}
) {
  sdk.capabilities = capabilities;
  return renderHook(() =>
    useMcpView<unknown>('test-view', { view: 'issues', ...options })
  );
}

export const deliver = (result: ToolResult) =>
  act(() => sdk.app.ontoolresult?.(result));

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
