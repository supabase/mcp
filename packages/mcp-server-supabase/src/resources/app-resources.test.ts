import { describe, expect, test } from 'vitest';
import showIssuesHtml from '@supabase/mcp-ui/show-issues.html';
import {
  CREATE_PROJECT_UI_URI,
  DISPLAY_MODES_PLACEHOLDER,
  getAppResources,
  SHOW_ISSUES_UI_URI,
  viewMeta,
  withDisplayModes,
  type AppResourcesOptions,
} from './app-resources.js';

describe('withDisplayModes and viewMeta', () => {
  const MARKER = (modes: string) =>
    `<meta name="supabase-display-modes" content="${modes}" /><p>view</p>`;

  test('the built issues view has the placeholder to rewrite', () => {
    expect(showIssuesHtml).toContain(DISPLAY_MODES_PLACEHOLDER);
  });

  test.each([
    {
      name: 'inline only leaves the HTML as it was',
      displayModes: ['inline'],
      marker: 'inline',
      preference: {},
    },
    {
      name: 'fullscreen first is declared and preferred',
      displayModes: ['fullscreen', 'inline'],
      marker: 'fullscreen inline',
      preference: { preferredDisplayMode: 'fullscreen' },
    },
  ] as const)('$name', ({ displayModes, marker, preference }) => {
    expect(withDisplayModes(MARKER('inline'), displayModes)).toBe(
      MARKER(marker)
    );
    expect(viewMeta({ displayModes })).toEqual({
      ui: {
        csp: { connectDomains: [], resourceDomains: [] },
        prefersBorder: false,
        permissions: { clipboardWrite: {} },
        ...preference,
      },
      'openai/ui': { availableDisplayModes: displayModes },
    });
  });
});

describe('getAppResources allowedDisplayModes', () => {
  async function declared(uri: string, options: AppResourcesOptions = {}) {
    const view = getAppResources(options).find((r) => r.uri === uri);
    if (!view) throw new Error(`no view ${uri}`);
    const meta = view._meta as {
      ui: { preferredDisplayMode?: string };
      'openai/ui': { availableDisplayModes: string[] };
    };
    const { text } = (await view.read(uri as never)) as { text: string };
    const marker = /name="supabase-display-modes" content="([^"]*)"/.exec(text);
    return {
      available: meta['openai/ui'].availableDisplayModes,
      preferred: meta.ui.preferredDisplayMode,
      marker: marker?.[1],
    };
  }

  const inline = {
    available: ['inline'],
    preferred: undefined,
    marker: 'inline',
  };

  test.each([
    { name: 'by default', options: {} },
    { name: 'with inline only', options: { allowedDisplayModes: ['inline'] } },
  ] as const)('the issues view is inline only $name', async ({ options }) => {
    expect(await declared(SHOW_ISSUES_UI_URI, options)).toEqual(inline);
  });

  test('the issues view declares fullscreen first and prefers it when allowed', async () => {
    expect(
      await declared(SHOW_ISSUES_UI_URI, {
        allowedDisplayModes: ['fullscreen', 'inline'],
      })
    ).toEqual({
      available: ['fullscreen', 'inline'],
      preferred: 'fullscreen',
      marker: 'fullscreen inline',
    });
  });

  test('the issues view falls back to inline when none of its modes is allowed', async () => {
    expect(
      await declared(SHOW_ISSUES_UI_URI, { allowedDisplayModes: ['pip'] })
    ).toEqual(inline);
  });

  test('a view that only has inline stays inline when fullscreen is allowed', async () => {
    // Only the issues view's built HTML carries the display-modes marker.
    const { marker, ...meta } = await declared(CREATE_PROJECT_UI_URI, {
      allowedDisplayModes: ['fullscreen', 'inline'],
    });
    expect(marker).toBeUndefined();
    expect(meta).toEqual({ available: ['inline'], preferred: undefined });
  });
});
