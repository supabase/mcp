import { describe, expect, test } from 'vitest';
import { normalizeAppsTelemetry } from './index.js';

describe('normalizeAppsTelemetry', () => {
  test('keeps an https host as its origin', () => {
    expect(
      normalizeAppsTelemetry({
        posthogHost: 'https://us.i.posthog.com/some/path/?q=1#x',
        posthogKey: 'phc_key',
      })
    ).toStrictEqual({
      posthogHost: 'https://us.i.posthog.com',
      posthogKey: 'phc_key',
    });
  });

  test('keeps a non-default port', () => {
    expect(
      normalizeAppsTelemetry({
        posthogHost: 'https://localhost:8443/',
        posthogKey: 'phc_key',
      })?.posthogHost
    ).toBe('https://localhost:8443');
  });

  test.each([
    ['no config', undefined],
    [
      'an http host',
      { posthogHost: 'http://us.i.posthog.com', posthogKey: 'k' },
    ],
    ['a garbage host', { posthogHost: 'not a url', posthogKey: 'k' }],
    ['an empty host', { posthogHost: '', posthogKey: 'k' }],
    ['another scheme', { posthogHost: 'javascript:alert(1)', posthogKey: 'k' }],
    [
      'an empty key',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: '' },
    ],
    ['a missing key', { posthogHost: 'https://us.i.posthog.com' }],
    [
      'a non-string key',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: 1 as never },
    ],
  ])('disables telemetry for %s', (_, config) => {
    expect(normalizeAppsTelemetry(config)).toBeUndefined();
  });
});
