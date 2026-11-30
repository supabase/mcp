import { AGENT_SKILLS_INDEX_URL, DEFAULT_SKILLS_TTL_MS } from './constants.js';
import {
  fetchSkillsManifest,
  type FetchSkillsManifestOptions,
  type SkillsManifest,
} from './manifest.js';

export type SkillsProviderOptions = FetchSkillsManifestOptions & {
  /**
   * How long a fetched manifest is served before the next call re-fetches
   * it. Defaults to {@linkcode DEFAULT_SKILLS_TTL_MS}.
   */
  ttlMs?: number;
  /** Injectable clock for tests. Defaults to `Date.now`. */
  now?: () => number;
};

export type SkillsProvider = {
  readonly ttlMs: number;
  /**
   * Returns the current skills manifest, re-fetching (downloading, verifying,
   * and unpacking every skill archive) only when the cached one is older
   * than `ttlMs`. Concurrent calls during a refresh share the same in-flight
   * fetch instead of triggering duplicate downloads.
   */
  getManifest(): Promise<SkillsManifest>;
  /** Drops the cached manifest so the next `getManifest()` call re-fetches. */
  invalidate(): void;
};

const MAX_SHARED_PROVIDERS = 32;

function assertValidTtlMs(ttlMs: number): void {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 0) {
    throw new RangeError(
      `ttlMs must be a non-negative safe integer, got ${ttlMs}`
    );
  }
}

/**
 * Wraps {@linkcode fetchSkillsManifest} with an in-memory, time-to-live
 * cache, so a busy server doesn't re-download and re-unpack every skill
 * archive on every `skills/list` / `skills/get` / `resources/read` call.
 */
export function createSkillsProvider(
  options: SkillsProviderOptions = {}
): SkillsProvider {
  const {
    ttlMs = DEFAULT_SKILLS_TTL_MS,
    now = Date.now,
    ...fetchOptions
  } = options;
  assertValidTtlMs(ttlMs);

  let cached: { manifest: SkillsManifest; expiresAt: number } | undefined;
  let inflight: Promise<SkillsManifest> | undefined;

  async function refresh(): Promise<SkillsManifest> {
    const manifest = await fetchSkillsManifest(fetchOptions);
    cached = { manifest, expiresAt: now() + ttlMs };
    return manifest;
  }

  return {
    ttlMs,
    async getManifest() {
      if (cached && cached.expiresAt > now()) {
        return cached.manifest;
      }

      if (!inflight) {
        inflight = refresh().finally(() => {
          inflight = undefined;
        });
      }

      return inflight;
    },
    invalidate() {
      cached = undefined;
    },
  };
}

const sharedProviders = new Map<string, SkillsProvider>();

/**
 * Returns a process-scoped {@linkcode SkillsProvider} keyed by index URL, TTL,
 * and user-agent so stateless per-request servers share a single TTL cache.
 * Calls with injected `fetchImpl` or `now` return an isolated provider.
 */
export function getSharedSkillsProvider(
  options: SkillsProviderOptions = {}
): SkillsProvider {
  const ttlMs =
    options.ttlMs === undefined ? DEFAULT_SKILLS_TTL_MS : options.ttlMs;
  assertValidTtlMs(ttlMs);

  if (options.fetchImpl !== undefined || options.now !== undefined) {
    return createSkillsProvider(options);
  }

  const key = JSON.stringify([
    options.indexUrl ?? AGENT_SKILLS_INDEX_URL,
    ttlMs,
    options.userAgent ?? '',
  ]);
  let provider = sharedProviders.get(key);
  if (!provider) {
    if (sharedProviders.size >= MAX_SHARED_PROVIDERS) {
      const oldestKey = sharedProviders.keys().next().value;
      if (oldestKey !== undefined) {
        sharedProviders.delete(oldestKey);
      }
    }
    provider = createSkillsProvider(options);
    sharedProviders.set(key, provider);
  }
  return provider;
}

export function clearSharedSkillsProviders(): void {
  sharedProviders.clear();
}
