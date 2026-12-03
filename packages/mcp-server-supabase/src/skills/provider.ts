import {
  emitSkillsEvent,
  SkillsRefreshError,
  type SkillsEventHandler,
} from './events.js';
import { fetchSkills, type SupabaseSkill } from './manifest.js';

/**
 * Discovery index from the latest `supabase/agent-skills` GitHub release.
 * Each entry names a `.tar.gz` archive and its sha256 digest.
 */
export const AGENT_SKILLS_INDEX_URL =
  'https://github.com/supabase/agent-skills/releases/latest/download/index.json';

/** How long fetched skills are served before a background refresh starts. */
export const SKILLS_TTL_MS = 5 * 60 * 1000;

export type SkillsProviderOptions = {
  /** Discovery index URL. Defaults to {@linkcode AGENT_SKILLS_INDEX_URL}. */
  indexUrl?: string;
  /** Injectable for tests; a provider with a custom fetch is never shared. */
  fetchImpl?: typeof fetch;
  /** Refresh and skip events. A shared provider keeps the first handler it was created with. */
  onEvent?: SkillsEventHandler;
};

export type SkillsManifest = {
  skills: readonly SupabaseSkill[];
  /** True while a background refresh is replacing an expired manifest. */
  stale: boolean;
};

export type SkillsProvider = {
  getManifest(): Promise<SkillsManifest>;
};

/**
 * In-memory stale-while-revalidate cache over {@linkcode fetchSkills}: the
 * first call awaits a fetch, expired hits are served stale while one
 * background refresh runs, and a failed refresh keeps the last good manifest.
 */
export function createSkillsProvider({
  indexUrl = AGENT_SKILLS_INDEX_URL,
  fetchImpl,
  onEvent,
}: SkillsProviderOptions = {}): SkillsProvider {
  let cached:
    | { skills: readonly SupabaseSkill[]; expiresAt: number }
    | undefined;
  let inflight: Promise<readonly SupabaseSkill[]> | undefined;

  function refresh(background: boolean) {
    inflight ??= (async () => {
      const startedAt = Date.now();
      try {
        const { skills, fetchedArchives, reusedArchives } = await fetchSkills({
          indexUrl,
          fetchImpl,
          previous: cached?.skills,
          onEvent,
        });
        cached = { skills, expiresAt: Date.now() + SKILLS_TTL_MS };
        emitSkillsEvent(onEvent, {
          type: 'refresh_succeeded',
          background,
          durationMs: Date.now() - startedAt,
          skillCount: skills.length,
          fetchedArchives,
          reusedArchives,
        });
        return skills;
      } catch (error) {
        emitSkillsEvent(onEvent, {
          type: 'refresh_failed',
          background,
          durationMs: Date.now() - startedAt,
          message:
            error instanceof SkillsRefreshError
              ? error.message
              : 'skills refresh failed',
        });
        throw error;
      } finally {
        inflight = undefined;
      }
    })();
    return inflight;
  }

  return {
    async getManifest() {
      if (!cached) {
        return { skills: await refresh(false), stale: false };
      }
      const stale = cached.expiresAt <= Date.now();
      if (stale) {
        void refresh(true).catch(() => {});
      }
      return { skills: cached.skills, stale };
    },
  };
}

const sharedProviders = new Map<string, SkillsProvider>();

/**
 * Returns the process-wide provider for `indexUrl`, so servers created per
 * request share one cache.
 */
export function getSharedSkillsProvider(
  options: SkillsProviderOptions = {}
): SkillsProvider {
  if (options.fetchImpl) {
    return createSkillsProvider(options);
  }
  const indexUrl = options.indexUrl ?? AGENT_SKILLS_INDEX_URL;
  let provider = sharedProviders.get(indexUrl);
  if (!provider) {
    provider = createSkillsProvider(options);
    sharedProviders.set(indexUrl, provider);
  }
  return provider;
}

export function clearSharedSkillsProviders(): void {
  sharedProviders.clear();
}
