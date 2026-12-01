import type { SkillCacheScope } from '@modelcontextprotocol/core/ext/skills';
import {
  resource,
  type Resource,
  type SkillsServerConfig,
} from '@supabase/mcp-utils';
import { SKILL_URI_SCHEME } from './constants.js';
import { isTextMimeType, type SkillsManifest } from './manifest.js';
import { assertValidTtlMs, type SkillsProvider } from './provider.js';

export type SkillsCacheScope = SkillCacheScope;

export type SkillsWireOptions = {
  /** Wire `ttlMs` on 2026-07-28 responses. Defaults to `provider.ttlMs`. */
  responseTtlMs?: number;
  /** Wire `cacheScope` on 2026-07-28 responses. Defaults to `'public'`. */
  cacheScope?: SkillsCacheScope;
};

function assertValidCacheScope(
  cacheScope: unknown
): asserts cacheScope is SkillsCacheScope {
  if (cacheScope !== 'public' && cacheScope !== 'private') {
    throw new RangeError(
      `cacheScope must be 'public' or 'private', got ${String(cacheScope)}`
    );
  }
}
function toSkillResources(manifest: SkillsManifest): Resource[] {
  return manifest.skills.flatMap((skill) =>
    skill.files.map((file) =>
      resource(file.uri, {
        name: file.path,
        mimeType: file.mimeType,
        async read(uri: string) {
          if (isTextMimeType(file.mimeType)) {
            try {
              return {
                uri,
                mimeType: file.mimeType,
                text: new TextDecoder('utf-8', {
                  ignoreBOM: true,
                  fatal: true,
                }).decode(file.bytes),
              };
            } catch {
              // Fall back to base64 blob for invalid UTF-8 under a text MIME type.
            }
          }
          return {
            uri,
            mimeType: file.mimeType,
            blob: Buffer.from(file.bytes).toString('base64'),
          };
        },
      })
    )
  );
}

/**
 * Adapts a {@linkcode SkillsProvider} into `@supabase/mcp-utils`'s
 * `createMcpServer({ skills })` config.
 */
export function createSkillsServerConfig(
  provider: SkillsProvider,
  options: SkillsWireOptions = {}
): SkillsServerConfig {
  const responseTtlMs =
    options.responseTtlMs === undefined
      ? provider.ttlMs
      : options.responseTtlMs;
  assertValidTtlMs(responseTtlMs, 'responseTtlMs');

  const cacheScope =
    options.cacheScope === undefined ? 'public' : options.cacheScope;
  assertValidCacheScope(cacheScope);

  return {
    scheme: SKILL_URI_SCHEME,
    list: async () => {
      const manifest = await provider.getManifest();
      return {
        skills: manifest.skills.map((entry) => entry.skill),
        ttlMs: manifest.stale ? 0 : responseTtlMs,
        cacheScope,
      };
    },
    resources: async () => toSkillResources(await provider.getManifest()),
  };
}
