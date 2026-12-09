import type { App, McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  declaredDisplayModes,
  layoutOf,
  useViewDisplayMode,
  type ViewDisplayMode,
} from './use-display-mode';
import type { GeneralTelemetry } from './use-view-telemetry';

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

/** Telemetry that sends nothing (see `useMcpView`'s tests for what it sends). */
function quietTelemetry(): GeneralTelemetry {
  const state = {};
  return {
    trackGeneral: () => {},
    snapshotTrackGeneral: () => () => {},
    current: () => state,
    update: (next) => Object.assign(state, next),
  };
}

function hook(initialProps: Props) {
  const telemetry = quietTelemetry();
  return renderHook(
    ({ hostContext, displayModes = BOTH, app = null }: Props) =>
      useViewDisplayMode({
        app,
        hostContext,
        declared: displayModes,
        telemetry,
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

describe('layoutOf', () => {
  const capped = (maxHeight: number | undefined): McpUiHostContext => ({
    displayMode: 'fullscreen',
    containerDimensions: { maxWidth: maxHeight && 588, maxHeight },
  });

  it.each<[string, 'fit' | 'fill', McpUiHostContext | undefined]>([
    ['no host context', 'fit', undefined],
    ['no container dimensions', 'fit', { displayMode: 'fullscreen' }],
    [
      'a fixed height',
      'fill',
      { containerDimensions: { width: 600, height: 700 } },
    ],
    // ChatGPT's fullscreen, once it has sent the cap.
    ['fullscreen with a cap', 'fill', capped(797)],
    ['fullscreen before the cap', 'fit', capped(undefined)],
    ['inline with a cap', 'fit', INLINE_HOST],
    [
      'a cap and no mode',
      'fit',
      { containerDimensions: { width: 600, maxHeight: 800 } },
    ],
  ])('%s: %s', (_, layout, hostContext) => {
    expect(layoutOf(hostContext)).toBe(layout);
  });
});

describe('useViewDisplayMode', () => {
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
    expect(result.current).toMatchObject({
      layout: 'fit',
      cappedHeight: undefined,
    });

    rerender({
      hostContext: {
        displayMode: 'fullscreen',
        containerDimensions: { width: 600, height: 700 },
      },
    });
    expect(result.current).toMatchObject({
      layout: 'fill',
      cappedHeight: undefined,
    });
  });

  it('fills a fullscreen cap, taking it as its height, once the host sends it', () => {
    const { result, rerender } = hook({
      hostContext: {
        ...INLINE_HOST,
        displayMode: 'fullscreen',
        containerDimensions: { maxWidth: undefined, maxHeight: undefined },
      },
    });
    expect(result.current).toMatchObject({
      layout: 'fit',
      cappedHeight: undefined,
    });

    rerender({
      hostContext: {
        ...INLINE_HOST,
        displayMode: 'fullscreen',
        containerDimensions: { maxWidth: 588, maxHeight: 797 },
      },
    });
    expect(result.current).toMatchObject({ layout: 'fill', cappedHeight: 797 });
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
