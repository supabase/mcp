import { renderHook } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { useMcpView } from './use-mcp-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupHook, hostChanges, view } from './use-mcp-view.test-harness';
import { sdk } from './use-mcp-view.test-sdk';

vi.mock('@modelcontextprotocol/ext-apps/react', async () =>
  (await import('./use-mcp-view.test-sdk')).mockExtAppsReact()
);

afterEach(cleanupHook);

describe('useMcpView', () => {
  describe('host context', () => {
    /**
     * A view that keeps the display mode its app listener last read, and logs
     * each render's `hostContext` mode beside it.
     */
    function listening() {
      const renders: [unknown, unknown][] = [];
      const hook = renderHook(() => {
        const view = useMcpView<unknown>('test-view', { view: 'issues' });
        const [heard, setHeard] = useState<unknown>();
        const { app } = view;
        useEffect(() => {
          if (!app) return;
          const listener = () => setHeard(app.getHostContext()?.displayMode);
          listener();
          app.addEventListener('hostcontextchanged', listener);
          return () => app.removeEventListener('hostcontextchanged', listener);
        }, [app]);
        renders.push([view.hostContext?.displayMode, heard]);
        return view;
      });
      return { ...hook, renders };
    }

    it('takes each change, merged into the context', () => {
      sdk.hostContext = { theme: 'light', displayMode: 'inline' };
      const { result } = view();

      hostChanges({ displayMode: 'fullscreen' });
      expect(result.current.hostContext).toEqual({
        theme: 'light',
        displayMode: 'fullscreen',
      });
    });

    it('renders what an app listener sets with the new context, on connect and on each change', () => {
      sdk.hostContext = { displayMode: 'inline' };
      const { renders } = listening();
      expect(renders.at(-1)).toEqual(['inline', 'inline']);

      renders.length = 0;
      hostChanges({ displayMode: 'fullscreen' });
      expect(renders).toEqual([['fullscreen', 'fullscreen']]);
    });
  });
});
