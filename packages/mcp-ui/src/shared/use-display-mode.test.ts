import type { App, McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  declaredDisplayModes,
  useDisplayMode,
  type ViewDisplayMode,
} from './use-display-mode';

afterEach(cleanup);

type Props = {
  hostContext?: McpUiHostContext;
  displayModes?: readonly ViewDisplayMode[];
  app?: App | null;
};

const BOTH: readonly ViewDisplayMode[] = ['fullscreen', 'inline'];
const INLINE_HOST: McpUiHostContext = {
  displayMode: 'inline',
  availableDisplayModes: ['inline', 'fullscreen'],
  containerDimensions: { width: 600, maxHeight: 800 },
};

function fakeApp(answer: () => Promise<{ mode: string }>) {
  return { requestDisplayMode: vi.fn(answer) } as unknown as App & {
    requestDisplayMode: ReturnType<typeof vi.fn>;
  };
}

function hook(initialProps: Props) {
  return renderHook(
    ({ hostContext, displayModes = BOTH, app = null }: Props) =>
      useDisplayMode({
        app,
        hostContext,
        displayModes,
        // As `useMcpView` gives it: the app's request, answered by mode.
        requestDisplayMode: app
          ? async (mode) => (await app.requestDisplayMode({ mode })).mode
          : undefined,
      }),
    { initialProps }
  );
}

describe('declaredDisplayModes', () => {
  function doc(html: string) {
    const parsed = document.implementation.createHTMLDocument();
    parsed.head.innerHTML = html;
    return parsed;
  }

  it('is inline only without a marker or a document', () => {
    expect(declaredDisplayModes(doc(''))).toEqual(['inline']);
    expect(declaredDisplayModes(undefined)).toEqual(['inline']);
  });

  it('adds fullscreen only when the marker lists it', () => {
    expect(
      declaredDisplayModes(
        doc('<meta name="supabase-display-modes" content="fullscreen inline">')
      )
    ).toEqual(['fullscreen', 'inline']);
    expect(
      declaredDisplayModes(
        doc('<meta name="supabase-display-modes" content="pip sidebar">')
      )
    ).toEqual(['inline']);
  });
});

describe('useDisplayMode', () => {
  it('is inline and fits before the host says anything', () => {
    const { result } = hook({});
    expect(result.current).toMatchObject({
      mode: 'inline',
      canExpand: false,
      layout: 'fit',
    });
  });

  it('fills a container with a fixed height, and fits one with a cap', () => {
    const { result, rerender } = hook({ hostContext: INLINE_HOST });
    expect(result.current.layout).toBe('fit');

    rerender({
      hostContext: {
        displayMode: 'fullscreen',
        containerDimensions: { width: 600, height: 700 },
      },
    });
    expect(result.current.layout).toBe('fill');
  });

  it('can expand only when declared, offered by the host, and inline', () => {
    const app = fakeApp(async () => ({ mode: 'fullscreen' }));
    expect(
      hook({ app, hostContext: INLINE_HOST }).result.current.canExpand
    ).toBe(true);
    expect(
      hook({ app, hostContext: INLINE_HOST, displayModes: ['inline'] }).result
        .current.canExpand
    ).toBe(false);
    expect(
      hook({
        app,
        hostContext: { ...INLINE_HOST, availableDisplayModes: ['inline'] },
      }).result.current.canExpand
    ).toBe(false);
    expect(
      hook({ app, hostContext: { ...INLINE_HOST, displayMode: 'fullscreen' } })
        .result.current.canExpand
    ).toBe(false);
    expect(hook({ hostContext: INLINE_HOST }).result.current.canExpand).toBe(
      false
    );
    expect(app.requestDisplayMode).not.toHaveBeenCalled();
  });

  it('follows the mode the host answers with', async () => {
    const app = fakeApp(async () => ({ mode: 'fullscreen' }));
    const { result } = hook({ app, hostContext: INLINE_HOST });

    await act(() => result.current.expand());
    expect(app.requestDisplayMode).toHaveBeenCalledWith({ mode: 'fullscreen' });
    expect(result.current.mode).toBe('fullscreen');
    expect(result.current.canExpand).toBe(false);
  });

  it('stays inline when the host declines or fails', async () => {
    const declining = fakeApp(async () => ({ mode: 'inline' }));
    const declined = hook({ app: declining, hostContext: INLINE_HOST });
    await act(() => declined.result.current.expand());
    expect(declined.result.current).toMatchObject({
      mode: 'inline',
      canExpand: true,
    });

    const failing = fakeApp(async () => {
      throw new Error('Not supported.');
    });
    const failed = hook({ app: failing, hostContext: INLINE_HOST });
    await act(() => failed.result.current.expand());
    expect(failed.result.current.mode).toBe('inline');
  });

  it('follows the host context after an answer', async () => {
    const app = fakeApp(async () => ({ mode: 'fullscreen' }));
    const { result, rerender } = hook({ app, hostContext: INLINE_HOST });
    await act(() => result.current.expand());

    rerender({
      app,
      hostContext: { ...INLINE_HOST, displayMode: 'fullscreen' },
    });
    expect(result.current.mode).toBe('fullscreen');

    // The user closes the panel from the host's chrome.
    rerender({ app, hostContext: INLINE_HOST });
    expect(result.current).toMatchObject({ mode: 'inline', canExpand: true });
  });
});
