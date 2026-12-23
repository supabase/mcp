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
  describe('with a display modes marker in its HTML', () => {
    afterEach(() => {
      document.head
        .querySelectorAll('meta[name="supabase-display-modes"]')
        .forEach((meta) => meta.remove());
    });

    function marked(content: string) {
      const meta = document.createElement('meta');
      meta.name = 'supabase-display-modes';
      meta.content = content;
      document.head.append(meta);
    }

    it.each([
      ['inline', ['inline']],
      ['fullscreen inline', ['fullscreen', 'inline']],
      ['fullscreen', ['fullscreen', 'inline']],
      // Claude fails `ui/initialize` on an unknown mode: never declare one.
      ['fullscreen sidebar pip', ['fullscreen', 'inline']],
      ['sidebar', ['inline']],
      ['', ['inline']],
    ])('"%s" declares %j', (content, declared) => {
      marked(content);
      view();
      expect(sdk.declared).toEqual({ availableDisplayModes: declared });
    });
  });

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

  describe('size reports', () => {
    const FIT = {
      displayMode: 'inline',
      containerDimensions: { width: 600, maxHeight: 800 },
    };
    const FILL = {
      displayMode: 'fullscreen',
      containerDimensions: { width: 600, height: 700 },
    };

    it('reports the size itself, never through the SDK on connect', () => {
      view();
      expect(sdk.autoResize).toBe(false);
      expect(sdk.sizeReports).toEqual(['on']);
    });

    it('stops in a fixed-height container and starts again once the view fits', () => {
      sdk.hostContext = FIT;
      view();
      expect(sdk.sizeReports).toEqual(['on']);

      hostChanges(FILL);
      expect(sdk.sizeReports).toEqual(['on', 'off']);
      // Other host context changes in fill don't start them.
      hostChanges({ theme: 'dark' });
      expect(sdk.sizeReports).toEqual(['on', 'off']);

      hostChanges(FIT);
      expect(sdk.sizeReports).toEqual(['on', 'off', 'on']);
    });

    it('never reports when the view opens in a fixed-height container', () => {
      sdk.hostContext = FILL;
      view();
      expect(sdk.sizeReports).toEqual([]);
    });

    it('reports in fullscreen until the host has measured the height', () => {
      sdk.hostContext = {
        displayMode: 'fullscreen',
        containerDimensions: { width: 600 },
      };
      view();
      expect(sdk.sizeReports).toEqual(['on']);
    });

    it('sends nothing of its own in a fixed-height container', () => {
      sdk.hostContext = FIT;
      view();
      hostChanges(FILL);
      expect(sdk.sizesSent).toEqual([]);
    });

    it('takes a fullscreen cap as its height and sends it, again when it changes', () => {
      // ChatGPT: fullscreen first, the cap in a later notification.
      sdk.hostContext = FIT;
      view();
      hostChanges({
        displayMode: 'fullscreen',
        containerDimensions: { maxHeight: undefined, maxWidth: undefined },
      });
      expect(sdk.sizeReports).toEqual(['on']);
      expect(sdk.sizesSent).toEqual([]);

      hostChanges({ containerDimensions: { maxHeight: 797, maxWidth: 588 } });
      expect(sdk.sizeReports).toEqual(['on', 'off']);
      expect(sdk.sizesSent).toEqual([{ height: 797 }]);

      hostChanges({ theme: 'dark' });
      hostChanges({ containerDimensions: { maxHeight: 640, maxWidth: 588 } });
      expect(sdk.sizesSent).toEqual([{ height: 797 }, { height: 640 }]);

      // Back inline, the view reports its own size again.
      hostChanges(FIT);
      expect(sdk.sizeReports).toEqual(['on', 'off', 'on']);
      expect(sdk.sizesSent).toEqual([{ height: 797 }, { height: 640 }]);
    });
  });
});
