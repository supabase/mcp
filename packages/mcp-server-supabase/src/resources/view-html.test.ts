import { describe, expect, test } from 'vitest';
import { loadViewHtml } from './view-html.js';

describe('view html', () => {
  test('reads a view once and serves the same document after that', async () => {
    const pending = loadViewHtml('create-project');

    expect(loadViewHtml('create-project')).toBe(pending);
    const html = await pending;

    expect(html).toMatch(/^<!doctype html>/i);
    expect(await loadViewHtml('create-project')).toBe(html);
  });

  test('keeps the views apart', async () => {
    const html = await Promise.all([
      loadViewHtml('create-branch'),
      loadViewHtml('create-project'),
      loadViewHtml('show-issues'),
    ]);

    expect(new Set(html).size).toBe(html.length);
  });
});
