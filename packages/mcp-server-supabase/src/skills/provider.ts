import {
  AGENT_SKILLS_INDEX_URL,
  DEFAULT_SKILLS_FETCH_TIMEOUT_MS,
  DEFAULT_SKILLS_TTL_MS,
} from './constants.js';
import {
  emitSkillsEvent,
  sanitizeSkillsErrorMessage,
  type SkillsEventHandler,
} from './events.js';
import {
  assertValidFetchTimeoutMs,
  fetchSkillsManifestWithStats,
  type FetchSkillsManifestOptions,
  type SkillsManifest,
  type SupabaseSkill,
} from './manifest.js';

export type SkillsCacheScope = 'public' | 'private';

export type SkillsProviderOptions = Omit<
  FetchSkillsManifestOptions,
  'previousSkills'
> & {
  /**
   * How long a fetched manifest is served before the next call re-fetches
   * it. Defaults to {@linkcode DEFAULT_SKILLS_TTL_MS}.
   */
  ttlMs?: number;
  /**
   * Wire `ttlMs` advertised on 2026-07-28 `skills/list` and `skills/get`
   * responses. Defaults to `ttlMs`.
   */
  responseTtlMs?: number;
  /**
   * Wire `cacheScope` advertised on 2026-07-28 `skills/list` and `skills/get`
   * responses. Defaults to `'public'`.
   */
  cacheScope?: SkillsCacheScope;
  /** Injectable clock for tests. Defaults to `Date.now`. */
  now?: () => number;
  /** Pass a stable function reference to share the process-scoped cache via `getSharedSkillsProvider`. */
  onEvent?: SkillsEventHandler;
};

export type SkillsProvider = {
  readonly ttlMs: number;
  readonly responseTtlMs: number;
  readonly cacheScope: SkillsCacheScope;
  /**
   * Returns the current skills manifest. Fresh hits return immediately;
   * expired hits with `ttlMs > 0` return a stale manifest (`stale: true`)
   * and trigger a single-flight background refresh, keeping the
   * last-known-good manifest if it fails. `ttlMs: 0` awaits a fresh fetch.
   */
  getManifest(): Promise<SkillsManifest>;
  /** Drops the cached manifest so the next `getManifest()` call re-fetches. */
  invalidate(): void;
};

const MAX_SHARED_PROVIDERS = 32;

function assertValidTtlMs(ttlMs: number, name = 'ttlMs'): void {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 0) {
    throw new RangeError(
      `${name} must be a non-negative safe integer, got ${ttlMs}`
    );
  }
}

function assertValidCacheScope(
  cacheScope: unknown
): asserts cacheScope is SkillsCacheScope {
  if (cacheScope !== 'public' && cacheScope !== 'private') {
    throw new RangeError(
      `cacheScope must be 'public' or 'private', got ${String(cacheScope)}`
    );
  }
}

function resolveProviderConfig(options: SkillsProviderOptions) {
  const ttlMs =
    options.ttlMs === undefined ? DEFAULT_SKILLS_TTL_MS : options.ttlMs;
  assertValidTtlMs(ttlMs, 'ttlMs');

  const responseTtlMs =
    options.responseTtlMs === undefined ? ttlMs : options.responseTtlMs;
  assertValidTtlMs(responseTtlMs, 'responseTtlMs');

  const cacheScope =
    options.cacheScope === undefined ? 'public' : options.cacheScope;
  assertValidCacheScope(cacheScope);

  const fetchTimeoutMs =
    options.fetchTimeoutMs === undefined
      ? DEFAULT_SKILLS_FETCH_TIMEOUT_MS
      : options.fetchTimeoutMs;
  assertValidFetchTimeoutMs(fetchTimeoutMs);

  return { ttlMs, responseTtlMs, cacheScope, fetchTimeoutMs };
}

/**
 * Caches fetched skills manifests in memory with TTL and stale-while-revalidate
 * so a busy server doesn't re-download and re-unpack every archive per call.
 */
export function createSkillsProvider(
  options: SkillsProviderOptions = {}
): SkillsProvider {
  const { ttlMs, responseTtlMs, cacheScope, fetchTimeoutMs } =
    resolveProviderConfig(options);
  const {
    now = Date.now,
    onEvent,
    ttlMs: _ttlMs,
    responseTtlMs: _responseTtlMs,
    cacheScope: _cacheScope,
    ...fetchOptions
  } = options;

  let cached: { manifest: SkillsManifest; expiresAt: number } | undefined;
  let inflight: Promise<SkillsManifest> | undefined;
  let generation = 0;

  async function refresh(
    myGeneration: number,
    background: boolean,
    previousSkills?: readonly SupabaseSkill[]
  ): Promise<SkillsManifest> {
    const startedAt = now();
    try {
      const { manifest, fetchedArchives, reusedArchives } =
        await fetchSkillsManifestWithStats({
          ...fetchOptions,
          fetchTimeoutMs,
          previousSkills,
          onEvent,
          drainBeforeReject: background,
        });
      const completedAt = now();
      if (myGeneration === generation) {
        cached = { manifest, expiresAt: completedAt + ttlMs };
      }
      emitSkillsEvent(onEvent, {
        type: 'refresh_succeeded',
        background,
        durationMs: Math.max(0, completedAt - startedAt),
        skillCount: manifest.skills.length,
        fetchedArchives,
        reusedArchives,
      });
      return manifest;
    } catch (error) {
      emitSkillsEvent(onEvent, {
        type: 'refresh_failed',
        background,
        durationMs: Math.max(0, now() - startedAt),
        message: sanitizeSkillsErrorMessage(error),
      });
      throw error;
    }
  }

  function startRefresh(
    background: boolean,
    previousSkills?: readonly SupabaseSkill[]
  ): Promise<SkillsManifest> {
    if (!inflight) {
      const myGeneration = generation;
      const promise = refresh(myGeneration, background, previousSkills).finally(
        () => {
          if (inflight === promise) {
            inflight = undefined;
          }
        }
      );
      inflight = promise;
    }
    return inflight;
  }

  return {
    ttlMs,
    responseTtlMs,
    cacheScope,
    async getManifest() {
      if (cached && ttlMs > 0) {
        const { manifest, expiresAt } = cached;
        if (expiresAt > now()) {
          emitSkillsEvent(onEvent, {
            type: 'cache_hit',
            stale: false,
            skillCount: manifest.skills.length,
          });
          return manifest;
        }
        const staleGeneration = generation;
        emitSkillsEvent(onEvent, {
          type: 'cache_hit',
          stale: true,
          skillCount: manifest.skills.length,
        });
        if (generation === staleGeneration && !inflight) {
          void startRefresh(true, manifest.skills).catch(() => {
            if (!onEvent) {
              console.error('[skills] background refresh failed');
            }
          });
        }
        return { ...manifest, stale: true };
      }

      return startRefresh(false, cached?.manifest.skills);
    },
    invalidate() {
      generation++;
      cached = undefined;
      inflight = undefined;
    },
  };
}

const sharedProviders = new Map<string, SkillsProvider>();
const onEventIds = new WeakMap<SkillsEventHandler, number>();
let nextOnEventId = 1;

function getOnEventKey(onEvent: SkillsEventHandler | undefined): number {
  if (!onEvent) return 0;
  let id = onEventIds.get(onEvent);
  if (id === undefined) {
    id = nextOnEventId++;
    onEventIds.set(onEvent, id);
  }
  return id;
}

/**
 * Returns a process-scoped {@linkcode SkillsProvider} keyed by its cache and
 * fetch options so stateless per-request servers share a single TTL cache.
 * Calls with injected `fetchImpl` or `now` return an isolated provider.
 */
export function getSharedSkillsProvider(
  options: SkillsProviderOptions = {}
): SkillsProvider {
  const { ttlMs, responseTtlMs, cacheScope, fetchTimeoutMs } =
    resolveProviderConfig(options);

  if (options.fetchImpl !== undefined || options.now !== undefined) {
    return createSkillsProvider(options);
  }

  const key = JSON.stringify([
    options.indexUrl ?? AGENT_SKILLS_INDEX_URL,
    ttlMs,
    responseTtlMs,
    cacheScope,
    fetchTimeoutMs,
    options.userAgent ?? '',
    getOnEventKey(options.onEvent),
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
