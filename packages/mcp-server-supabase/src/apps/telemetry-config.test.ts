import { describe, expect, test } from 'vitest';
import { normalizeAppsTelemetry } from './telemetry-config.js';

describe('normalizeAppsTelemetry', () => {
  test('keeps an https host as its origin', () => {
    expect(
      normalizeAppsTelemetry({
        posthogHost: 'https://us.i.posthog.com/',
        posthogKey: 'phc_key',
      })
    ).toStrictEqual({
      posthogHost: 'https://us.i.posthog.com',
      posthogKey: 'phc_key',
    });
  });

  test('trims the key', () => {
    expect(
      normalizeAppsTelemetry({
        posthogHost: 'https://us.i.posthog.com',
        posthogKey: '  phc_key\n',
      })?.posthogKey
    ).toBe('phc_key');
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
      { posthogHost: 'http://us.i.posthog.com', posthogKey: 'phc_key' },
    ],
    ['a garbage host', { posthogHost: 'not a url', posthogKey: 'phc_key' }],
    ['an empty host', { posthogHost: '', posthogKey: 'phc_key' }],
    [
      'another scheme',
      { posthogHost: 'javascript:alert(1)', posthogKey: 'phc_key' },
    ],
    [
      'an empty key',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: '' },
    ],
    ['a missing key', { posthogHost: 'https://us.i.posthog.com' }],
    [
      'a non-string key',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: 1 as never },
    ],
    [
      'a blank key',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: '  ' },
    ],
    [
      'a personal API key',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: 'phx_secret' },
    ],
    [
      'a personal API key with whitespace',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: ' phx_secret' },
    ],
    [
      'a key with no known prefix',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: 'k' },
    ],
    [
      'a key with another prefix',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: 'phs_secret' },
    ],
    [
      'a bare project key prefix',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: 'phc_' },
    ],
    [
      'a bare project key prefix with whitespace',
      { posthogHost: 'https://us.i.posthog.com', posthogKey: ' phc_\n' },
    ],
    [
      'a host with a path',
      { posthogHost: 'https://us.i.posthog.com/ingest', posthogKey: 'phc_key' },
    ],
    [
      'a host with a query',
      { posthogHost: 'https://us.i.posthog.com/?q=1', posthogKey: 'phc_key' },
    ],
    [
      'a host with a fragment',
      { posthogHost: 'https://us.i.posthog.com/#x', posthogKey: 'phc_key' },
    ],
    [
      'a host with credentials',
      {
        posthogHost: 'https://user:pass@us.i.posthog.com',
        posthogKey: 'phc_key',
      },
    ],
    [
      'a host with a username',
      { posthogHost: 'https://user@us.i.posthog.com', posthogKey: 'phc_key' },
    ],
  ])('disables telemetry for %s', (_, config) => {
    expect(normalizeAppsTelemetry(config)).toBeUndefined();
  });
});
