import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_SKILLS_INDEX_URL } from './constants.js';
import { type SkillsEvent, sanitizeSkillsErrorMessage } from './events.js';
import { MAX_SKILLS_FETCH_TIMEOUT_MS } from './manifest.js';
import {
  clearSharedSkillsProviders,
  createSkillsProvider,
  getSharedSkillsProvider,
  type SkillsProvider,
} from './provider.js';
import {
  binaryResponse,
  buildTarball,
  createFakeFetch,
  createIndexFetch,
  jsonResponse,
  sha256,
  skillMd,
} from './test-helpers.js';

function createCountingFetch() {
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return jsonResponse({ skills: [] });
  }) as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('createSkillsProvider', () => {
  it('caches within ttl, re-fetches after expiry or invalidate, and deduplicates concurrent callers', async () => {
    let now = 1_000;
    let indexCalls = 0;
    const gate = deferred();
    let blockFirst = true;

    const provider = createSkillsProvider({
      ttlMs: 10_000,
      now: () => now,
      fetchImpl: (async () => {
        indexCalls++;
        if (blockFirst) {
          blockFirst = false;
          await gate.promise;
        }
        return jsonResponse({ skills: [] });
      }) as typeof fetch,
    });

    const [a, b] = await Promise.all([
      provider.getManifest(),
      provider.getManifest(),
      Promise.resolve().then(() => gate.resolve()),
    ]);
    expect(a).toBe(b);
    expect(indexCalls).toBe(1);

    now += 5_000;
    expect(await provider.getManifest()).toBe(a);
    expect(indexCalls).toBe(1);

    provider.invalidate();
    await provider.getManifest();
    expect(indexCalls).toBe(2);
  });

  it('retries after a failed cold fetch instead of caching the rejection', async () => {
    let attempts = 0;
    const provider = createSkillsProvider({
      ttlMs: 60_000,
      fetchImpl: (async () => {
        attempts++;
        return attempts === 1
          ? new Response('boom', { status: 503 })
          : jsonResponse({ skills: [] });
      }) as typeof fetch,
    });

    await expect(provider.getManifest()).rejects.toThrow(/503/);
    expect((await provider.getManifest()).skills).toEqual([]);
    expect(attempts).toBe(2);
  });

  it('validates ttlMs, responseTtlMs, cacheScope, and fetchTimeoutMs and supports independent responseTtlMs', async () => {
    const { fetchImpl, calls } = createCountingFetch();
    const defaults = createSkillsProvider({ ttlMs: 60_000, fetchImpl });
    expect(defaults.responseTtlMs).toBe(60_000);
    expect(defaults.cacheScope).toBe('public');

    const independent = createSkillsProvider({
      ttlMs: 300_000,
      responseTtlMs: 0,
      cacheScope: 'private',
      fetchTimeoutMs: MAX_SKILLS_FETCH_TIMEOUT_MS,
      fetchImpl,
    });
    expect(independent.ttlMs).toBe(300_000);
    expect(independent.responseTtlMs).toBe(0);
    expect(independent.cacheScope).toBe('private');
    await independent.getManifest();
    await independent.getManifest();
    expect(calls()).toBe(1);

    expect(
      createSkillsProvider({ ttlMs: 0, fetchTimeoutMs: 0, fetchImpl }).ttlMs
    ).toBe(0);

    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, null]) {
      const n = bad as unknown as number;
      expect(() => createSkillsProvider({ ttlMs: n })).toThrow(RangeError);
      expect(() => createSkillsProvider({ responseTtlMs: n })).toThrow(
        RangeError
      );
      expect(() => createSkillsProvider({ fetchTimeoutMs: n })).toThrow(
        RangeError
      );
    }
    expect(() =>
      createSkillsProvider({ fetchTimeoutMs: MAX_SKILLS_FETCH_TIMEOUT_MS + 1 })
    ).toThrow(RangeError);
    for (const badScope of ['shared', '', null]) {
      expect(() =>
        createSkillsProvider({ cacheScope: badScope as unknown as 'public' })
      ).toThrow(RangeError);
    }
  });

  it('awaits a fresh fetch on every call when ttlMs is 0', async () => {
    const v1Tar = await buildTarball({ 'SKILL.md': skillMd('alpha', 'v1') });
    const v2Tar = await buildTarball({ 'SKILL.md': skillMd('alpha', 'v2') });
    let version: 'v1' | 'v2' = 'v1';
    let indexCalls = 0;

    const provider = createSkillsProvider({
      ttlMs: 0,
      fetchImpl: createFakeFetch({
        [AGENT_SKILLS_INDEX_URL]: () => {
          indexCalls++;
          const tar = version === 'v1' ? v1Tar : v2Tar;
          return jsonResponse({
            skills: [
              {
                name: 'alpha',
                type: 'archive',
                description: version,
                url: `https://example.com/${version}.tar.gz`,
                digest: sha256(tar),
              },
            ],
          });
        },
        'https://example.com/v1.tar.gz': () => binaryResponse(v1Tar),
        'https://example.com/v2.tar.gz': () => binaryResponse(v2Tar),
      }),
    });

    const first = await provider.getManifest();
    expect(first.stale).toBeFalsy();
    expect(first.skills[0]?.frontmatter.description).toBe('v1');

    version = 'v2';
    const second = await provider.getManifest();
    expect(second.stale).toBeFalsy();
    expect(second.skills[0]?.frontmatter.description).toBe('v2');
    expect(indexCalls).toBe(2);
  });

  it('serves stale manifest on expiry, refreshes in background, and reuses unchanged digests', async () => {
    const alphaTar = await buildTarball({
      'SKILL.md': skillMd('alpha', 'alpha v1'),
    });
    const betaV1Tar = await buildTarball({
      'SKILL.md': skillMd('beta', 'beta v1'),
    });
    const betaV2Tar = await buildTarball({
      'SKILL.md': skillMd('beta', 'beta v2'),
    });
    let now = 0;
    let version: 'v1' | 'v2' = 'v1';
    let alphaDownloads = 0;
    let betaDownloads = 0;
    const v2Done = deferred();

    const provider = createSkillsProvider({
      ttlMs: 1_000,
      now: () => now,
      onEvent: (e) => {
        if (e.type === 'refresh_succeeded' && e.background) v2Done.resolve();
      },
      fetchImpl: createFakeFetch({
        [AGENT_SKILLS_INDEX_URL]: () =>
          jsonResponse({
            skills: [
              {
                name: 'alpha',
                type: 'archive',
                description: 'alpha',
                url: 'https://example.com/alpha.tar.gz',
                digest: sha256(alphaTar),
              },
              {
                name: 'beta',
                type: 'archive',
                description: version === 'v1' ? 'beta v1' : 'beta v2',
                url: `https://example.com/beta-${version}.tar.gz`,
                digest: sha256(version === 'v1' ? betaV1Tar : betaV2Tar),
              },
            ],
          }),
        'https://example.com/alpha.tar.gz': () => {
          alphaDownloads++;
          return binaryResponse(alphaTar);
        },
        'https://example.com/beta-v1.tar.gz': () => {
          betaDownloads++;
          return binaryResponse(betaV1Tar);
        },
        'https://example.com/beta-v2.tar.gz': () => {
          betaDownloads++;
          return binaryResponse(betaV2Tar);
        },
      }),
    });

    const initial = await provider.getManifest();
    expect(initial.stale).toBeFalsy();
    expect(initial.skills[1]?.frontmatter.description).toBe('beta v1');

    version = 'v2';
    now = 1_001;
    const stale = await provider.getManifest();
    expect(stale.stale).toBe(true);
    expect(stale.skills[1]?.frontmatter.description).toBe('beta v1');

    await v2Done.promise;
    const refreshed = await provider.getManifest();
    expect(refreshed.stale).toBeFalsy();
    expect(refreshed.skills[0]).toBe(initial.skills[0]);
    expect(refreshed.skills[1]?.frontmatter.description).toBe('beta v2');
    expect(alphaDownloads).toBe(1);
    expect(betaDownloads).toBe(2);
  });

  it('keeps last-known-good manifest on background failure and recovers on retry', async () => {
    const v1Tar = await buildTarball({ 'SKILL.md': skillMd('alpha', 'v1') });
    const v2Tar = await buildTarball({ 'SKILL.md': skillMd('alpha', 'v2') });
    let now = 0;
    let phase: 'v1' | 'fail' | 'v2' = 'v1';
    const bgFailed = deferred();
    const bgRecovered = deferred();

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const provider = createSkillsProvider({
        ttlMs: 1_000,
        now: () => now,
        onEvent: (e) => {
          if (e.type === 'refresh_failed' && e.background) bgFailed.resolve();
          if (e.type === 'refresh_succeeded' && e.background)
            bgRecovered.resolve();
        },
        fetchImpl: createFakeFetch({
          [AGENT_SKILLS_INDEX_URL]: () => {
            if (phase === 'fail') return new Response('down', { status: 503 });
            const tar = phase === 'v1' ? v1Tar : v2Tar;
            return jsonResponse({
              skills: [
                {
                  name: 'alpha',
                  type: 'archive',
                  description: phase,
                  url: `https://example.com/${phase}.tar.gz`,
                  digest: sha256(tar),
                },
              ],
            });
          },
          'https://example.com/v1.tar.gz': () => binaryResponse(v1Tar),
          'https://example.com/v2.tar.gz': () => binaryResponse(v2Tar),
        }),
      });

      await provider.getManifest();

      phase = 'fail';
      now = 2_000;
      const stale = await provider.getManifest();
      expect(stale.stale).toBe(true);
      expect(stale.skills[0]?.frontmatter.description).toBe('v1');
      await bgFailed.promise;
      await new Promise<void>((r) => setImmediate(r));

      phase = 'v2';
      now = 4_000;
      await provider.getManifest();
      await bgRecovered.promise;
      expect(
        (await provider.getManifest()).skills[0]?.frontmatter.description
      ).toBe('v2');
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('logs sanitized background failure to console.error when no onEvent is set', async () => {
    const v1Tar = await buildTarball({ 'SKILL.md': skillMd('alpha', 'v1') });
    let now = 0;
    let fail = false;
    const logged = deferred();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {
      logged.resolve();
    });
    try {
      const provider = createSkillsProvider({
        ttlMs: 1_000,
        now: () => now,
        fetchImpl: createFakeFetch({
          [AGENT_SKILLS_INDEX_URL]: () =>
            fail
              ? new Response('down', { status: 503 })
              : jsonResponse({
                  skills: [
                    {
                      name: 'alpha',
                      type: 'archive',
                      description: 'v1',
                      url: 'https://example.com/v1.tar.gz',
                      digest: sha256(v1Tar),
                    },
                  ],
                }),
          'https://example.com/v1.tar.gz': () => binaryResponse(v1Tar),
        }),
      });
      await provider.getManifest();
      fail = true;
      now = 2_000;
      await provider.getManifest();
      await logged.promise;
      expect(errorSpy).toHaveBeenCalledWith(
        '[skills] background refresh failed'
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps background partial failure single-flight until siblings settle, while failing cold partial refresh promptly', async () => {
    const alphaTar = await buildTarball({ 'SKILL.md': skillMd('alpha') });
    const betaTar = await buildTarball({ 'SKILL.md': skillMd('beta') });

    const coldBeta = deferred<Response>();
    const coldProvider = createSkillsProvider({
      fetchTimeoutMs: 0,
      fetchImpl: createFakeFetch({
        [AGENT_SKILLS_INDEX_URL]: () =>
          jsonResponse({
            skills: [
              {
                name: 'alpha',
                type: 'archive',
                description: 'alpha',
                url: 'https://example.com/alpha.tar.gz',
                digest: sha256(alphaTar),
              },
              {
                name: 'beta',
                type: 'archive',
                description: 'beta',
                url: 'https://example.com/beta.tar.gz',
                digest: sha256(betaTar),
              },
            ],
          }),
        'https://example.com/alpha.tar.gz': () =>
          new Response('down', { status: 503 }),
        'https://example.com/beta.tar.gz': () => coldBeta.promise,
      }),
    });
    try {
      await expect(coldProvider.getManifest()).rejects.toThrow(/HTTP 503/);
    } finally {
      coldBeta.resolve(binaryResponse(betaTar));
    }

    const alphaV2 = await buildTarball({ 'SKILL.md': skillMd('alpha', 'v2') });
    const betaV2 = await buildTarball({ 'SKILL.md': skillMd('beta', 'v2') });
    let now = 0;
    let indexCalls = 0;
    let phase: 'v1' | 'v2' = 'v1';
    let betaStarted = false;
    const bgBeta = deferred<Response>();
    const bgFailed = deferred();
    const singleFlightProvider = createSkillsProvider({
      ttlMs: 1_000,
      fetchTimeoutMs: 0,
      now: () => now,
      onEvent: (e) => {
        if (e.type === 'refresh_failed' && e.background) bgFailed.resolve();
      },
      fetchImpl: createFakeFetch({
        [AGENT_SKILLS_INDEX_URL]: () => {
          indexCalls++;
          return jsonResponse({
            skills: [
              {
                name: 'alpha',
                type: 'archive',
                description: phase,
                url: `https://example.com/alpha-${phase}.tar.gz`,
                digest: sha256(phase === 'v1' ? alphaTar : alphaV2),
              },
              {
                name: 'beta',
                type: 'archive',
                description: phase,
                url: `https://example.com/beta-${phase}.tar.gz`,
                digest: sha256(phase === 'v1' ? betaTar : betaV2),
              },
            ],
          });
        },
        'https://example.com/alpha-v1.tar.gz': () => binaryResponse(alphaTar),
        'https://example.com/beta-v1.tar.gz': () => binaryResponse(betaTar),
        'https://example.com/alpha-v2.tar.gz': () =>
          new Response('down', { status: 503 }),
        'https://example.com/beta-v2.tar.gz': () => {
          betaStarted = true;
          return bgBeta.promise;
        },
      }),
    });

    await singleFlightProvider.getManifest();
    phase = 'v2';
    now = 2_000;
    await singleFlightProvider.getManifest();
    await new Promise<void>((r) => setImmediate(r));
    expect(betaStarted).toBe(true);

    await singleFlightProvider.getManifest();
    expect(indexCalls).toBe(2);

    bgBeta.resolve(binaryResponse(betaV2));
    await bgFailed.promise;
  });

  it('ignores an obsolete background refresh after invalidate() in both settlement orders', async () => {
    const tars = {
      v1: await buildTarball({ 'SKILL.md': skillMd('alpha', 'v1') }),
      v2: await buildTarball({ 'SKILL.md': skillMd('alpha', 'v2') }),
      v3: await buildTarball({ 'SKILL.md': skillMd('alpha', 'v3') }),
      v4: await buildTarball({ 'SKILL.md': skillMd('alpha', 'v4') }),
      v5: await buildTarball({ 'SKILL.md': skillMd('alpha', 'v5') }),
    };
    const indexFor = (key: keyof typeof tars) =>
      jsonResponse({
        skills: [
          {
            name: 'alpha',
            type: 'archive',
            description: key,
            url: `https://example.com/${key}.tar.gz`,
            digest: sha256(tars[key]),
          },
        ],
      });

    let now = 0;
    let indexCalls = 0;
    let v2Downloaded = false;
    let v4Downloaded = false;
    const v2Gate = deferred();
    const v4Gate = deferred();
    const v5Gate = deferred();
    const v2Built = deferred();
    const v4Built = deferred();

    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => {
      if (v4Downloaded) v4Built.resolve();
      else if (v2Downloaded) v2Built.resolve();
      return 1_000;
    });

    try {
      const provider = createSkillsProvider({
        ttlMs: 1_000,
        now: () => now,
        fetchImpl: createFakeFetch({
          [AGENT_SKILLS_INDEX_URL]: async () => {
            indexCalls++;
            if (indexCalls === 1) return indexFor('v1');
            if (indexCalls === 2) {
              await v2Gate.promise;
              return indexFor('v2');
            }
            if (indexCalls === 3) return indexFor('v3');
            if (indexCalls === 4) {
              await v4Gate.promise;
              return indexFor('v4');
            }
            await v5Gate.promise;
            return indexFor('v5');
          },
          'https://example.com/v1.tar.gz': () => binaryResponse(tars.v1),
          'https://example.com/v2.tar.gz': () => {
            v2Downloaded = true;
            return binaryResponse(tars.v2);
          },
          'https://example.com/v3.tar.gz': () => binaryResponse(tars.v3),
          'https://example.com/v4.tar.gz': () => {
            v4Downloaded = true;
            return binaryResponse(tars.v4);
          },
          'https://example.com/v5.tar.gz': () => binaryResponse(tars.v5),
        }),
      });

      // Order A: replacement (v3) settles before obsolete refresh (v2).
      await provider.getManifest();
      now += 1_001;
      await provider.getManifest();
      provider.invalidate();
      expect(
        (await provider.getManifest()).skills[0]?.frontmatter.description
      ).toBe('v3');

      v2Gate.resolve();
      await v2Built.promise;
      await new Promise<void>((r) => setImmediate(r));
      expect(
        (await provider.getManifest()).skills[0]?.frontmatter.description
      ).toBe('v3');

      // Order B: obsolete refresh (v4) settles while replacement (v5) is still pending.
      now += 1_001;
      await provider.getManifest();
      provider.invalidate();
      const pendingReplacement = provider.getManifest();

      v4Gate.resolve();
      await v4Built.promise;
      await new Promise<void>((r) => setImmediate(r));

      const joinedReplacement = provider.getManifest();
      v5Gate.resolve();
      const [r1, r2] = await Promise.all([
        pendingReplacement,
        joinedReplacement,
      ]);
      expect(r1.skills[0]?.frontmatter.description).toBe('v5');
      expect(r2).toBe(r1);
      expect(indexCalls).toBe(5);
    } finally {
      dateNowSpy.mockRestore();
    }
  });

  it('emits sanitized lifecycle events, tracks reused archives, and suppresses console.error', async () => {
    const alphaTar = await buildTarball({
      'SKILL.md': skillMd('alpha', 'alpha v1'),
    });
    const betaV1Tar = await buildTarball({
      'SKILL.md': skillMd('beta', 'beta v1'),
    });
    const betaV2Tar = await buildTarball({
      'SKILL.md': skillMd('beta', 'beta v2'),
    });
    let now = 100;
    let phase: 'v1' | 'v2' | 'http_503' | 'bad_schema' | 'raw_leak' = 'v1';
    const v2Refreshed = deferred();
    const bgFailed = deferred();
    const events: SkillsEvent[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const provider = createSkillsProvider({
      ttlMs: 1_000,
      now: () => now,
      onEvent: (event) => {
        events.push(event);
        if (event.type === 'refresh_succeeded' && event.background)
          v2Refreshed.resolve();
        if (event.type === 'refresh_failed' && event.background)
          bgFailed.resolve();
      },
      fetchImpl: createFakeFetch({
        [AGENT_SKILLS_INDEX_URL]: () => {
          now += 50;
          if (phase === 'http_503')
            return new Response('down', { status: 503 });
          if (phase === 'bad_schema') {
            return jsonResponse({
              skills: [{ invalid: 'https://secret@host' }],
            });
          }
          if (phase === 'raw_leak') {
            throw new Error(
              'ECONNREFUSED https://token@internal.host/index.json'
            );
          }
          return jsonResponse({
            skills: [
              {
                name: 'alpha',
                type: 'archive',
                description: 'alpha',
                url: 'https://example.com/alpha.tar.gz',
                digest: sha256(alphaTar),
              },
              {
                name: 'beta',
                type: 'archive',
                description: `beta ${phase}`,
                url: `https://example.com/beta-${phase}.tar.gz`,
                digest: sha256(phase === 'v2' ? betaV2Tar : betaV1Tar),
              },
            ],
          });
        },
        'https://example.com/alpha.tar.gz': () => binaryResponse(alphaTar),
        'https://example.com/beta-v1.tar.gz': () => binaryResponse(betaV1Tar),
        'https://example.com/beta-v2.tar.gz': () => binaryResponse(betaV2Tar),
      }),
    });

    try {
      await provider.getManifest();
      await provider.getManifest();
      phase = 'v2';
      now += 1_001;
      await provider.getManifest();
      await v2Refreshed.promise;
      await new Promise<void>((r) => setImmediate(r));
      phase = 'http_503';
      now += 1_001;
      await provider.getManifest();
      await bgFailed.promise;
      provider.invalidate();
      phase = 'bad_schema';
      await expect(provider.getManifest()).rejects.toThrow();
      phase = 'raw_leak';
      await expect(provider.getManifest()).rejects.toThrow();

      expect(errorSpy).not.toHaveBeenCalled();
      expect(events).toEqual([
        {
          type: 'refresh_succeeded',
          background: false,
          durationMs: 50,
          skillCount: 2,
          fetchedArchives: 2,
          reusedArchives: 0,
        },
        { type: 'cache_hit', stale: false, skillCount: 2 },
        { type: 'cache_hit', stale: true, skillCount: 2 },
        {
          type: 'refresh_succeeded',
          background: true,
          durationMs: 50,
          skillCount: 2,
          fetchedArchives: 1,
          reusedArchives: 1,
        },
        { type: 'cache_hit', stale: true, skillCount: 2 },
        {
          type: 'refresh_failed',
          background: true,
          durationMs: 50,
          message: 'failed to fetch skills index: HTTP 503',
        },
        {
          type: 'refresh_failed',
          background: false,
          durationMs: 50,
          message: 'skills index failed schema validation',
        },
        {
          type: 'refresh_failed',
          background: false,
          durationMs: 50,
          message: 'skills index fetch failed',
        },
      ]);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('swallows sync/async errors from onEvent and handles reentrant invalidate() safely', async () => {
    const alphaTar = await buildTarball({ 'SKILL.md': skillMd('alpha') });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      let now = 0;
      let throwSync = true;
      const throwingProvider = createSkillsProvider({
        ttlMs: 1_000,
        now: () => now,
        onEvent: () => {
          if (throwSync) throw new Error('sync sink crash');
          return Promise.reject(
            new Error('async sink crash')
          ) as unknown as void;
        },
        fetchImpl: createIndexFetch([{ name: 'alpha', tarball: alphaTar }]),
      });

      const cold = await throwingProvider.getManifest();
      expect(await throwingProvider.getManifest()).toBe(cold);
      throwSync = false;
      now = 2_000;
      expect((await throwingProvider.getManifest()).stale).toBe(true);
      await new Promise<void>((r) => setImmediate(r));
      expect(unhandled).toEqual([]);

      // Reentrant invalidate() inside onEvent on fresh and stale hits must not throw.
      let reentrantNow = 0;
      let reentrantProvider!: SkillsProvider;
      reentrantProvider = createSkillsProvider({
        ttlMs: 1_000,
        now: () => reentrantNow,
        onEvent: (event) => {
          if (event.type === 'cache_hit') reentrantProvider.invalidate();
        },
        fetchImpl: createIndexFetch([{ name: 'alpha', tarball: alphaTar }]),
      });
      await reentrantProvider.getManifest();
      expect((await reentrantProvider.getManifest()).stale).toBeFalsy();
      await reentrantProvider.getManifest();
      reentrantNow = 2_000;
      expect((await reentrantProvider.getManifest()).stale).toBe(true);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('never forwards arbitrary prefixed errors containing non-URL secrets', () => {
    expect(
      sanitizeSkillsErrorMessage(
        new Error('skills index Authorization: Bearer super-secret-token')
      )
    ).toBe('Skills refresh failed');
    expect(
      sanitizeSkillsErrorMessage(new Error('skills index failed\nforged log'))
    ).toBe('Skills refresh failed');
    expect(sanitizeSkillsErrorMessage('raw string')).toBe(
      'Skills refresh failed'
    );
  });
});

describe('getSharedSkillsProvider', () => {
  afterEach(() => {
    clearSharedSkillsProviders();
  });

  it('keys providers by config and stable onEvent, isolates fetchImpl/now, and evicts oldest past 32', () => {
    const base = getSharedSkillsProvider({ ttlMs: 60_000 });
    expect(base).toBe(
      getSharedSkillsProvider({
        ttlMs: 60_000,
        responseTtlMs: 60_000,
        cacheScope: 'public',
      })
    );
    expect(base).not.toBe(getSharedSkillsProvider({ ttlMs: 120_000 }));
    expect(base).not.toBe(
      getSharedSkillsProvider({
        indexUrl: 'https://example.com/i.json',
        ttlMs: 60_000,
      })
    );
    expect(base).not.toBe(
      getSharedSkillsProvider({ ttlMs: 60_000, cacheScope: 'private' })
    );
    expect(base).not.toBe(
      getSharedSkillsProvider({ ttlMs: 60_000, responseTtlMs: 0 })
    );

    const { fetchImpl } = createCountingFetch();
    expect(getSharedSkillsProvider({ fetchImpl })).not.toBe(
      getSharedSkillsProvider({ fetchImpl })
    );
    expect(getSharedSkillsProvider({ now: () => 0 })).not.toBe(
      getSharedSkillsProvider({ now: () => 0 })
    );

    const handlerA = () => {};
    const handlerB = () => {};
    expect(getSharedSkillsProvider({ onEvent: handlerA })).toBe(
      getSharedSkillsProvider({ onEvent: handlerA })
    );
    expect(getSharedSkillsProvider({ onEvent: handlerA })).not.toBe(
      getSharedSkillsProvider({ onEvent: handlerB })
    );

    clearSharedSkillsProviders();
    const first = getSharedSkillsProvider({ ttlMs: 0 });
    for (let i = 1; i <= 32; i++) {
      getSharedSkillsProvider({ ttlMs: i });
    }
    expect(getSharedSkillsProvider({ ttlMs: 0 })).not.toBe(first);
  });

  it('rejects null options on a warm cache', () => {
    getSharedSkillsProvider({});
    expect(() =>
      getSharedSkillsProvider({ ttlMs: null as unknown as number })
    ).toThrow(RangeError);
    expect(() =>
      getSharedSkillsProvider({ responseTtlMs: null as unknown as number })
    ).toThrow(RangeError);
    expect(() =>
      getSharedSkillsProvider({ cacheScope: null as unknown as 'public' })
    ).toThrow(RangeError);
    expect(() =>
      getSharedSkillsProvider({ fetchTimeoutMs: null as unknown as number })
    ).toThrow(RangeError);
  });
});
