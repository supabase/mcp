import type { App } from '@modelcontextprotocol/ext-apps';
import { useCallback, useEffect, useRef } from 'react';
import {
  registerViewTool,
  type ViewTool,
  type ViewToolHandle,
} from './view-tools';

/** A view tool (see `view-tools.ts`) as the view has it in one render. */
export type McpViewTool = ViewTool & {
  /**
   * Hides the tool from the host for good: once a render says so, it is never
   * enabled again.
   */
  disabled?: boolean;
};

export type ViewToolsOptions = {
  /**
   * The tools the model can call, as of this render. A function, so it can
   * use values the view computes later in the render.
   */
  tools?: () => readonly McpViewTool[];
};

/**
 * Keeps a view's tools current: a call runs the `handler` of the latest
 * render, and a tool a render disables stays disabled. Returns the function
 * that registers them with an app, which the view calls before the app
 * connects so the handshake declares them. Stable.
 */
export function useViewTools(options: ViewToolsOptions): (app: App) => void {
  // `tools` as of the latest render: calls run its handlers, and a tool it
  // disables stays disabled.
  const latestTools = useRef(options.tools);
  // All of them, so disabling reaches each: `<StrictMode>` creates the app
  // twice in development.
  const registrations = useRef<{ name: string; handle: ViewToolHandle }[]>([]);
  const disabledTools = useRef(new Set<string>());
  useEffect(() => {
    latestTools.current = options.tools;
    for (const tool of options.tools?.() ?? []) {
      if (!tool.disabled || disabledTools.current.has(tool.name)) continue;
      disabledTools.current.add(tool.name);
      for (const { name, handle } of registrations.current) {
        if (name === tool.name) handle.disable();
      }
    }
  });
  return useCallback((app: App) => {
    for (const tool of latestTools.current?.() ?? []) {
      const handle = registerViewTool(app, {
        name: tool.name,
        description: tool.description,
        handler: () =>
          (
            latestTools.current?.().find(({ name }) => name === tool.name) ??
            tool
          ).handler(),
      });
      registrations.current.push({ name: tool.name, handle });
      if (disabledTools.current.has(tool.name)) handle.disable();
    }
  }, []);
}
