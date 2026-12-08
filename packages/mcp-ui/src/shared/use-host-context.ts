import type { App, McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import { useCallback, useRef, useState } from 'react';

/** Hears each new host context (see `HostContext.onHostContextChange`). */
export type HostContextListener = (hostContext: McpUiHostContext) => void;

export type HostContext = {
  /** The host context as of the latest read; undefined until the host sends one. */
  hostContext: McpUiHostContext | undefined;
  /**
   * Calls `listener` with the new host context each time it is read: on each
   * notification from the host, and when the view connects. It runs in the
   * same tick as the update to `hostContext`, so state it sets renders
   * together with the new context. Returns a function that stops it. Stable.
   */
  onHostContextChange: (listener: HostContextListener) => () => void;
  /**
   * Reads the whole host context from `app` and passes it on. Call it from
   * `app.onhostcontextchanged` and once the app has connected. The SDK has
   * already merged a notification's changed fields into `app.getHostContext()`.
   * Does nothing while the host has sent none. Stable.
   */
  readHostContext: (app: App) => void;
};

/**
 * Keeps the host context a view is shown with, and who hears each change of
 * it. The view calls `readHostContext` on the host's notifications and on
 * connect.
 */
export function useHostContext(): HostContext {
  const [hostContext, setHostContext] = useState<McpUiHostContext>();
  const hostContextListeners = useRef(new Set<HostContextListener>());
  const onHostContextChange = useCallback((listener: HostContextListener) => {
    const listeners = hostContextListeners.current;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  const readHostContext = useCallback((app: App) => {
    const context = app.getHostContext();
    if (!context) return;
    setHostContext(context);
    for (const listener of [...hostContextListeners.current]) listener(context);
  }, []);
  return { hostContext, onHostContextChange, readHostContext };
}
