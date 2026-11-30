import { afterEach, describe, expect, it } from 'vitest';
import { MAX_SKILLS_FETCH_TIMEOUT_MS } from './manifest.js';
import {
  clearSharedSkillsProviders,
  createSkillsProvider,
  getSharedSkillsProvider,
} from './provider.js';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** A fetch stub that counts calls to the discovery index URL. */
function createCountingFetch(): {
  fetchImpl: typeof fetch;
  calls: () => number;
} {
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return jsonResponse({ skills: [] });
  }) as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

describe('createSkillsProvider', () => {
  it('fetches once and serves the cached manifest within the ttl', async () => {
    let now = 0;
    const { fetchImpl, calls } = createCountingFetch();

    const provider = createSkillsProvider({
      ttlMs: 1000,
      now: () => now,
      fetchImpl,
    });

    const first = await provider.getManifest();
    now += 500;
    const second = await provider.getManifest();

    expect(first).toBe(second);
    expect(calls()).toBe(1);
  });

  it('re-fetches once the ttl has elapsed', async () => {
    let now = 0;
    const { fetchImpl, calls } = createCountingFetch();

    const provider = createSkillsProvider({
      ttlMs: 1000,
      now: () => now,
      fetchImpl,
    });

    await provider.getManifest();
    now += 999;
    await provider.getManifest();
    expect(calls()).toBe(1);

    now += 2;
    const manifest = await provider.getManifest();
    expect(calls()).toBe(2);
    expect(manifest.skills).toEqual([]);
  });

  it('invalidate() forces the next call to re-fetch even within the ttl', async () => {
    const { fetchImpl, calls } = createCountingFetch();
    const provider = createSkillsProvider({ ttlMs: 60_000, fetchImpl });

    await provider.getManifest();
    provider.invalidate();
    await provider.getManifest();

    expect(calls()).toBe(2);
  });

  it('shares a single in-flight fetch across concurrent callers', async () => {
    let calls = 0;
    let resolveFetch: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      resolveFetch = resolve;
    });

    const fetchImpl = (async () => {
      calls++;
      await gate;
      return jsonResponse({ skills: [] });
    }) as typeof fetch;

    const provider = createSkillsProvider({ ttlMs: 60_000, fetchImpl });

    const a = provider.getManifest();
    const b = provider.getManifest();
    resolveFetch?.();
    await Promise.all([a, b]);

    expect(calls).toBe(1);
  });

  it('retries after a failed fetch instead of caching the rejection', async () => {
    let attempt = 0;
    const fetchImpl = (async () => {
      attempt++;
      if (attempt === 1) {
        throw new Error('network error');
      }
      return jsonResponse({ skills: [] });
    }) as typeof fetch;

    const provider = createSkillsProvider({ ttlMs: 60_000, fetchImpl });

    await expect(provider.getManifest()).rejects.toThrow(
      'skills index fetch failed'
    );
    await expect(provider.getManifest()).resolves.toEqual(
      expect.objectContaining({ skills: [] })
    );
    expect(attempt).toBe(2);
  });

  it('accepts ttlMs of 0', () => {
    const { fetchImpl } = createCountingFetch();
    const provider = createSkillsProvider({ ttlMs: 0, fetchImpl });
    expect(provider.ttlMs).toBe(0);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid ttlMs %s',
    (ttlMs) => {
      expect(() => createSkillsProvider({ ttlMs })).toThrow(RangeError);
    }
  );

  it('defaults responseTtlMs to ttlMs and cacheScope to public', () => {
    const { fetchImpl } = createCountingFetch();
    const provider = createSkillsProvider({ ttlMs: 60_000, fetchImpl });
    expect(provider.responseTtlMs).toBe(60_000);
    expect(provider.cacheScope).toBe('public');
  });

  it('supports independent responseTtlMs and cacheScope while caching by ttlMs', async () => {
    const { fetchImpl, calls } = createCountingFetch();
    const provider = createSkillsProvider({
      ttlMs: 300_000,
      responseTtlMs: 0,
      cacheScope: 'private',
      fetchImpl,
    });

    expect(provider.ttlMs).toBe(300_000);
    expect(provider.responseTtlMs).toBe(0);
    expect(provider.cacheScope).toBe('private');

    await provider.getManifest();
    await provider.getManifest();
    expect(calls()).toBe(1);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, null])(
    'rejects invalid responseTtlMs %s',
    (responseTtlMs) => {
      expect(() =>
        createSkillsProvider({
          responseTtlMs: responseTtlMs as unknown as number,
        })
      ).toThrow(RangeError);
    }
  );

  it.each(['shared', '', null])(
    'rejects invalid cacheScope %s',
    (cacheScope) => {
      expect(() =>
        createSkillsProvider({
          cacheScope: cacheScope as unknown as 'public',
        })
      ).toThrow(RangeError);
    }
  );

  it.each([0, MAX_SKILLS_FETCH_TIMEOUT_MS])(
    'accepts valid fetchTimeoutMs %s',
    (fetchTimeoutMs) => {
      const { fetchImpl } = createCountingFetch();
      expect(() =>
        createSkillsProvider({ fetchTimeoutMs, fetchImpl })
      ).not.toThrow();
    }
  );

  it.each([
    MAX_SKILLS_FETCH_TIMEOUT_MS + 1,
    4_294_967_296,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    null,
  ])('rejects invalid fetchTimeoutMs %s', (fetchTimeoutMs) => {
    expect(() =>
      createSkillsProvider({
        fetchTimeoutMs: fetchTimeoutMs as unknown as number,
      })
    ).toThrow(RangeError);
  });
});

describe('getSharedSkillsProvider', () => {
  afterEach(() => {
    clearSharedSkillsProviders();
  });

  it('reuses provider for identical options', () => {
    const first = getSharedSkillsProvider({ ttlMs: 60_000 });
    const second = getSharedSkillsProvider({ ttlMs: 60_000 });
    const differentTtl = getSharedSkillsProvider({ ttlMs: 120_000 });
    const differentUrl = getSharedSkillsProvider({
      indexUrl: 'https://example.com/index.json',
      ttlMs: 60_000,
    });

    expect(first).toBe(second);
    expect(first).not.toBe(differentTtl);
    expect(first).not.toBe(differentUrl);
  });

  it('isolates provider when fetchImpl or now is injected', () => {
    const { fetchImpl } = createCountingFetch();
    const a = getSharedSkillsProvider({ fetchImpl });
    const b = getSharedSkillsProvider({ fetchImpl });
    const c = getSharedSkillsProvider({ now: () => 0 });
    const d = getSharedSkillsProvider({ now: () => 0 });

    expect(a).not.toBe(b);
    expect(c).not.toBe(d);
  });

  it('accepts ttlMs of 0', () => {
    const provider = getSharedSkillsProvider({ ttlMs: 0 });
    expect(provider.ttlMs).toBe(0);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid ttlMs %s',
    (ttlMs) => {
      expect(() => getSharedSkillsProvider({ ttlMs })).toThrow(RangeError);
    }
  );

  it('rejects null ttlMs on a warm cache', () => {
    getSharedSkillsProvider({});
    expect(() =>
      getSharedSkillsProvider({ ttlMs: null as unknown as number })
    ).toThrow(RangeError);
  });

  it('evicts the oldest entry when the shared cache exceeds 32 keys', () => {
    const first = getSharedSkillsProvider({ ttlMs: 0 });
    for (let i = 1; i <= 32; i++) {
      getSharedSkillsProvider({ ttlMs: i });
    }
    expect(getSharedSkillsProvider({ ttlMs: 0 })).not.toBe(first);
  });

  it('keys shared providers by cacheScope and responseTtlMs', () => {
    const base = getSharedSkillsProvider({ ttlMs: 60_000 });
    const explicitDefaults = getSharedSkillsProvider({
      ttlMs: 60_000,
      responseTtlMs: 60_000,
      cacheScope: 'public',
    });
    const privateScope = getSharedSkillsProvider({
      ttlMs: 60_000,
      cacheScope: 'private',
    });
    const zeroResponseTtl = getSharedSkillsProvider({
      ttlMs: 60_000,
      responseTtlMs: 0,
    });

    expect(base).toBe(explicitDefaults);
    expect(base).not.toBe(privateScope);
    expect(base).not.toBe(zeroResponseTtl);
    expect(privateScope).not.toBe(zeroResponseTtl);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, null])(
    'rejects invalid responseTtlMs %s on cold cache',
    (responseTtlMs) => {
      expect(() =>
        getSharedSkillsProvider({
          responseTtlMs: responseTtlMs as unknown as number,
        })
      ).toThrow(RangeError);
    }
  );

  it.each(['shared', '', null])(
    'rejects invalid cacheScope %s on cold cache',
    (cacheScope) => {
      expect(() =>
        getSharedSkillsProvider({
          cacheScope: cacheScope as unknown as 'public',
        })
      ).toThrow(RangeError);
    }
  );

  it('rejects null responseTtlMs and cacheScope on a warm cache', () => {
    getSharedSkillsProvider({});
    expect(() =>
      getSharedSkillsProvider({
        responseTtlMs: null as unknown as number,
      })
    ).toThrow(RangeError);
    expect(() =>
      getSharedSkillsProvider({
        cacheScope: null as unknown as 'public',
      })
    ).toThrow(RangeError);
  });

  it.each([0, MAX_SKILLS_FETCH_TIMEOUT_MS])(
    'accepts valid fetchTimeoutMs %s',
    (fetchTimeoutMs) => {
      expect(() => getSharedSkillsProvider({ fetchTimeoutMs })).not.toThrow();
    }
  );

  it.each([
    MAX_SKILLS_FETCH_TIMEOUT_MS + 1,
    4_294_967_296,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    null,
  ])('rejects invalid fetchTimeoutMs %s', (fetchTimeoutMs) => {
    expect(() =>
      getSharedSkillsProvider({
        fetchTimeoutMs: fetchTimeoutMs as unknown as number,
      })
    ).toThrow(RangeError);
  });
});
