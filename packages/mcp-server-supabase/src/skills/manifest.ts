import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { gunzipSync } from 'node:zlib';
import {
  SKILL_LIMITS,
  type Skill,
} from '@modelcontextprotocol/core/ext/skills';
import { skillEntry } from '@modelcontextprotocol/server/ext/skills';
import { extract as extractTar } from 'tar-stream';
import { z } from 'zod/v4';
import {
  emitSkillsEvent,
  SkillsRefreshError,
  type SkillsEventHandler,
} from './events.js';

const FETCH_TIMEOUT_MS = 10_000;
// Headroom over the per-skill byte limit for tar headers and padding.
const MAX_GUNZIP_OUTPUT_BYTES = SKILL_LIMITS.bytes * 2;

const skillsIndexSchema = z.object({
  skills: z.array(
    z.object({
      name: z.string(),
      type: z.literal('archive'),
      url: z.string(),
      digest: z.string(),
    })
  ),
});

type SkillIndexEntry = z.infer<typeof skillsIndexSchema>['skills'][number];

/** A skill file as served by `resources/read`, minus its `uri`. */
export type SkillFileContents = { mimeType: string } & (
  | { text: string }
  | { blob: string }
);

export type SupabaseSkill = {
  /** Tarball digest from the discovery index; unchanged archives are reused by it. */
  archiveDigest: string;
  /** SEP-2640 wire entry built by the SDK's `skillEntry`. */
  skill: Skill;
  /** Every file in the archive, keyed by resource URI. */
  files: Map<string, SkillFileContents>;
};

export type FetchSkillsOptions = {
  indexUrl: string;
  /** Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Previously fetched skills, reused when name and archive digest match. */
  previous?: readonly SupabaseSkill[];
  onEvent?: SkillsEventHandler;
};

function guessMimeType(path: string): string {
  if (path.endsWith('.md')) return 'text/markdown';
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.yaml') || path.endsWith('.yml'))
    return 'application/yaml';
  if (path.endsWith('.svg')) return 'image/svg+xml';
  return 'text/plain';
}

function toFileContents(path: string, bytes: Uint8Array): SkillFileContents {
  const mimeType = guessMimeType(path);
  try {
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    return { mimeType, text };
  } catch {
    return { mimeType, blob: Buffer.from(bytes).toString('base64') };
  }
}

async function fetchOk(
  url: string,
  label: string,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new SkillsRefreshError(
      `${label} ${timedOut ? 'timed out' : 'failed'}`
    );
  }
  if (!response.ok) {
    throw new SkillsRefreshError(`${label} failed: HTTP ${response.status}`);
  }
  return response;
}
type SkipReason = 'max_files' | 'max_bytes';

/**
 * Unpacks an archive into a path -> bytes map, or returns why it is skipped:
 * SEP-2640 says servers SHOULD NOT exceed 512 files or 16 MiB per skill.
 */
async function unpackTarball(
  tarball: Buffer
): Promise<Map<string, Uint8Array> | SkipReason> {
  let tar: Buffer;
  try {
    tar = gunzipSync(tarball, { maxOutputLength: MAX_GUNZIP_OUTPUT_BYTES });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      return 'max_bytes';
    }
    throw error;
  }

  const files = new Map<string, Uint8Array>();
  let totalBytes = 0;
  const entries = extractTar();
  entries.end(tar);
  for await (const entry of entries) {
    if (entry.header.type === 'file') {
      const bytes = await buffer(entry);
      totalBytes += bytes.byteLength;
      files.set(entry.header.name.replace(/^\.\//, ''), bytes);
    } else {
      entry.resume();
    }
  }

  if (files.size > SKILL_LIMITS.files) return 'max_files';
  if (totalBytes > SKILL_LIMITS.bytes) return 'max_bytes';
  return files;
}

async function buildSkill(
  entry: SkillIndexEntry,
  tarball: Buffer,
  onEvent?: SkillsEventHandler
): Promise<SupabaseSkill | undefined> {
  const unpacked = await unpackTarball(tarball);
  if (typeof unpacked === 'string') {
    emitSkillsEvent(onEvent, {
      type: 'skill_skipped',
      skillName: entry.name,
      reason: unpacked,
    });
    return undefined;
  }

  // Validates name, frontmatter and paths, and computes per-file digests and sizes.
  let skill: Skill;
  try {
    skill = await skillEntry(entry.name, Object.fromEntries(unpacked));
  } catch {
    throw new SkillsRefreshError('invalid skill archive');
  }

  const skillRoot = skill.uri.slice(0, -'SKILL.md'.length);
  const files = new Map<string, SkillFileContents>();
  for (const { uri } of Array.isArray(skill.resources) ? skill.resources : []) {
    const path = uri
      .slice(skillRoot.length)
      .split('/')
      .map(decodeURIComponent)
      .join('/');
    const bytes = unpacked.get(path);
    if (!bytes) {
      throw new SkillsRefreshError('invalid skill archive');
    }
    files.set(uri, toFileContents(path, bytes));
  }

  return { archiveDigest: entry.digest, skill, files };
}

/**
 * Fetches the agent-skills discovery index, reuses `previous` skills whose
 * archive digest is unchanged, and downloads, verifies and unpacks the rest.
 */
export async function fetchSkills({
  indexUrl,
  fetchImpl,
  previous = [],
  onEvent,
}: FetchSkillsOptions): Promise<{
  skills: SupabaseSkill[];
  fetchedArchives: number;
  reusedArchives: number;
}> {
  const indexResponse = await fetchOk(
    indexUrl,
    'skills index fetch',
    fetchImpl
  );
  const index = skillsIndexSchema.safeParse(await indexResponse.json());
  if (!index.success) {
    throw new SkillsRefreshError('skills index failed schema validation');
  }

  let fetchedArchives = 0;
  const skills = await Promise.all(
    index.data.skills.map(async (entry) => {
      const reused = previous.find(
        (skill) =>
          skill.skill.frontmatter.name === entry.name &&
          skill.archiveDigest === entry.digest
      );
      if (reused) {
        return reused;
      }

      fetchedArchives++;
      const response = await fetchOk(
        entry.url,
        'skill archive download',
        fetchImpl
      );
      const tarball = Buffer.from(await response.arrayBuffer());
      const digest = `sha256:${createHash('sha256').update(tarball).digest('hex')}`;
      if (digest !== entry.digest) {
        throw new SkillsRefreshError('skill archive digest mismatch');
      }
      return buildSkill(entry, tarball, onEvent);
    })
  );

  return {
    skills: skills.filter((skill) => skill !== undefined),
    fetchedArchives,
    reusedArchives: index.data.skills.length - fetchedArchives,
  };
}
