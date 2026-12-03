import type { SkillCacheScope } from '@modelcontextprotocol/core/ext/skills';
import type { SkillsServerConfig } from '@supabase/mcp-utils';
import { SKILLS_TTL_MS, type SkillsProvider } from './provider.js';

/** Adapts a {@linkcode SkillsProvider} to `createMcpServer({ skills })`. */
export function createSkillsServerConfig(
  provider: SkillsProvider,
  cacheScope: SkillCacheScope = 'public'
): SkillsServerConfig {
  return {
    async list() {
      const { skills, stale } = await provider.getManifest();
      return {
        skills: skills.map((entry) => entry.skill),
        ttlMs: stale ? 0 : SKILLS_TTL_MS,
        cacheScope,
      };
    },
    async read(uri) {
      const { skills } = await provider.getManifest();
      for (const { files } of skills) {
        const file = files.get(uri);
        if (file) {
          return { uri, ...file };
        }
      }
      return undefined;
    },
  };
}
