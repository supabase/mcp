import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type {
  Skill,
  SkillFrontmatter,
} from '@modelcontextprotocol/core/ext/skills';
import { SKILL_LIMITS } from '@modelcontextprotocol/core/ext/skills';
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { skillEntry } from '@modelcontextprotocol/server/ext/skills';
import { extract as extractTar } from 'tar-stream';
import { z } from 'zod/v4';
import {
  AGENT_SKILLS_INDEX_URL,
  DEFAULT_SKILLS_FETCH_TIMEOUT_MS,
  SKILL_URI_SCHEME,
} from './constants.js';
import {
  emitSkillsEvent,
  SkillsRefreshError,
  type SkillsEventHandler,
} from './events.js';

const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const SKILL_NAME_PATTERN = /^[\da-z]+(?:-[\da-z]+)*$/;
const MAX_SKILL_NAME_LENGTH = 64;
const SAFE_LOG_SKILL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_GUNZIP_OUTPUT_BYTES = SKILL_LIMITS.bytes * 2;
export const MAX_SKILLS_FETCH_TIMEOUT_MS = 2_147_483_647;

export function assertValidFetchTimeoutMs(timeoutMs: number): void {
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 0 ||
    timeoutMs > MAX_SKILLS_FETCH_TIMEOUT_MS
  ) {
    throw new RangeError(
      `fetchTimeoutMs must be an integer between 0 and ${MAX_SKILLS_FETCH_TIMEOUT_MS}, got ${timeoutMs}`
    );
  }
}

const skillIndexEntrySchema = z.object({
  name: z.string().min(1).max(MAX_SKILL_NAME_LENGTH).regex(SKILL_NAME_PATTERN),
  type: z.literal('archive'),
  description: z.string(),
  url: z.string(),
  digest: z.string().regex(SHA256_DIGEST_PATTERN),
});

const skillsIndexSchema = z.object({
  skills: z.array(skillIndexEntrySchema),
});

export type SkillIndexEntry = z.infer<typeof skillIndexEntrySchema>;

/**
 * One file unpacked from a skill's archive, with the material needed to
 * serve it over `resources/read`.
 */
export type SkillFile = {
  /** Resource URI, e.g. `skill://supabase/references/foo.md`. */
  uri: string;
  /** Path relative to the archive root, e.g. `references/foo.md`. */
  path: string;
  bytes: Uint8Array;
  digest: string;
  size: number;
  mimeType: string;
};

/** A single fetched-and-unpacked Supabase agent skill. */
export type SupabaseSkill = {
  /** The `SKILL.md` resource URI — the key `skills/get` resolves against. */
  uri: string;
  /** Tarball-level SHA-256 digest verified from the discovery index. */
  digest: string;
  frontmatter: SkillFrontmatter;
  /** Validated SEP-2640 wire entry built by `@modelcontextprotocol/server/ext/skills`. */
  skill: Skill;
  /** Every file in the unpacked archive, including `SKILL.md` itself. */
  files: SkillFile[];
};

export type SkillsManifest = {
  skills: SupabaseSkill[];
  fetchedAt: number;
  stale?: boolean;
};

export type FetchSkillsManifestOptions = {
  /** Discovery index URL. Defaults to {@linkcode AGENT_SKILLS_INDEX_URL}. */
  indexUrl?: string;
  /** Injectable for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  userAgent?: string;
  /** Per-request timeout in milliseconds; `0` disables the timeout. Defaults to {@linkcode DEFAULT_SKILLS_FETCH_TIMEOUT_MS}. */
  fetchTimeoutMs?: number;
  /** Previously verified skills reused when an index entry's name and digest match. */
  previousSkills?: readonly SupabaseSkill[];
  /** Optional sanitized observability hook; suppresses default `console.error` output when set. */
  onEvent?: SkillsEventHandler;
  /** Wait for all sibling archive fetches to settle before rejecting (used for background SWR). */
  drainBeforeReject?: boolean;
};

export type SkillsManifestFetchResult = {
  manifest: SkillsManifest;
  fetchedArchives: number;
  reusedArchives: number;
};

/** Whether a file's bytes should be served as UTF-8 `text` rather than a base64 `blob`. */
export function isTextMimeType(mimeType: string): boolean {
  return (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    mimeType === 'application/yaml'
  );
}

function guessMimeType(path: string): string {
  if (path.endsWith('.md')) return 'text/markdown';
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.yaml') || path.endsWith('.yml'))
    return 'application/yaml';
  if (path.endsWith('.svg')) return 'image/svg+xml';
  return 'text/plain';
}

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function createFetchInit(
  userAgent: string | undefined,
  fetchTimeoutMs: number
): RequestInit {
  const headers: Record<string, string> = {};
  if (userAgent) {
    headers['User-Agent'] = userAgent;
  }
  const signal =
    fetchTimeoutMs > 0 ? AbortSignal.timeout(fetchTimeoutMs) : undefined;
  return { headers, signal };
}

function rethrowFetchError(error: unknown, label: string): never {
  if (
    (error instanceof DOMException && error.name === 'TimeoutError') ||
    (error instanceof Error && error.name === 'TimeoutError')
  ) {
    throw new ProtocolError(
      ProtocolErrorCode.InternalError,
      `${label} timed out`
    );
  }
  throw new SkillsRefreshError(`${label} failed`);
}

async function fetchJson(
  url: string,
  fetchImpl: typeof fetch,
  userAgent: string | undefined,
  fetchTimeoutMs: number
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, createFetchInit(userAgent, fetchTimeoutMs));
  } catch (error) {
    rethrowFetchError(error, 'skills index fetch');
  }
  if (!response.ok) {
    throw new SkillsRefreshError(
      `failed to fetch skills index: HTTP ${response.status}`
    );
  }
  try {
    return await response.json();
  } catch (error) {
    rethrowFetchError(error, 'skills index fetch');
  }
}

async function downloadTarball(
  entry: SkillIndexEntry,
  fetchImpl: typeof fetch,
  userAgent: string | undefined,
  fetchTimeoutMs: number
): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetchImpl(
      entry.url,
      createFetchInit(userAgent, fetchTimeoutMs)
    );
  } catch (error) {
    rethrowFetchError(error, 'skill archive download');
  }
  if (!response.ok) {
    throw new SkillsRefreshError(
      `failed to download skill archive: HTTP ${response.status}`
    );
  }
  let buffer: Buffer;
  try {
    buffer = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    rethrowFetchError(error, 'skill archive download');
  }
  const actualDigest = sha256(buffer);
  if (actualDigest !== entry.digest) {
    throw new SkillsRefreshError(
      `digest mismatch for skill archive: expected ${entry.digest}, got ${actualDigest}`
    );
  }

  return buffer;
}

function isValidArchivePath(path: string): boolean {
  if (!path || path.includes('\\') || path.includes('\0')) {
    return false;
  }
  for (const segment of path.split('/')) {
    if (!segment || segment === '.' || segment === '..') {
      return false;
    }
  }
  return true;
}

/**
 * Gunzips and untars an archive's bytes into a path -> file-bytes map.
 * Returns `undefined` when bounded decompression exceeds `MAX_GUNZIP_OUTPUT_BYTES`
 * so the caller can skip only this oversized skill.
 */
function unpackTarball(
  buffer: Buffer
): Promise<Map<string, Uint8Array> | undefined> {
  let gunzipped: Buffer;
  try {
    gunzipped = gunzipSync(buffer, {
      maxOutputLength: MAX_GUNZIP_OUTPUT_BYTES,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
    ) {
      return Promise.resolve(undefined);
    }
    throw error;
  }

  const files = new Map<string, Uint8Array>();

  return new Promise((resolve, reject) => {
    const tarExtract = extractTar();
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      tarExtract.destroy();
      reject(error);
    };

    tarExtract.on('entry', (header, stream, next) => {
      if (header.type !== 'file') {
        stream.resume();
        next();
        return;
      }

      const path = header.name.replace(/^\.\//, '');
      if (!isValidArchivePath(path)) {
        stream.resume();
        fail(
          new SkillsRefreshError('skill archive contains invalid file path')
        );
        return;
      }
      if (files.has(path)) {
        stream.resume();
        fail(
          new SkillsRefreshError('skill archive contains duplicate file path')
        );
        return;
      }

      const chunks: Buffer[] = [];
      stream.on('data', (chunk: unknown) => chunks.push(chunk as Buffer));
      stream.on('error', fail);
      stream.on('end', () => {
        files.set(path, Buffer.concat(chunks));
        next();
      });
      stream.resume();
    });

    tarExtract.on('finish', () => {
      if (!settled) {
        settled = true;
        resolve(files);
      }
    });
    tarExtract.on('error', fail);
    tarExtract.end(gunzipped);
  });
}

function reportSkippedSkill(
  entryName: string,
  reason: 'max_files' | 'max_bytes',
  actual: number,
  limit: number,
  onEvent?: SkillsEventHandler
): undefined {
  const logName = SAFE_LOG_SKILL_NAME.test(entryName) ? entryName : '<invalid>';
  if (onEvent) {
    emitSkillsEvent(onEvent, {
      type: 'skill_skipped',
      skillName: logName,
      reason,
      actual,
      limit,
    });
  } else {
    const unit = reason === 'max_files' ? 'files' : 'bytes';
    console.error(
      `[skills] skipping skill "${logName}": ${actual} ${unit} exceeds the ${limit}-${unit.slice(0, -1)} practical limit this server enforces (SEP-2640 permits larger skills; hosts are not required to reject them)`
    );
  }
  return undefined;
}

async function buildSkill(
  entry: SkillIndexEntry,
  unpacked: Map<string, Uint8Array> | undefined,
  onEvent?: SkillsEventHandler
): Promise<SupabaseSkill | undefined> {
  if (!unpacked) {
    return reportSkippedSkill(
      entry.name,
      'max_bytes',
      MAX_GUNZIP_OUTPUT_BYTES,
      SKILL_LIMITS.bytes,
      onEvent
    );
  }

  let totalBytes = 0;
  for (const bytes of unpacked.values()) {
    totalBytes += bytes.byteLength;
  }

  if (unpacked.size > SKILL_LIMITS.files) {
    return reportSkippedSkill(
      entry.name,
      'max_files',
      unpacked.size,
      SKILL_LIMITS.files,
      onEvent
    );
  }
  if (totalBytes > SKILL_LIMITS.bytes) {
    return reportSkippedSkill(
      entry.name,
      'max_bytes',
      totalBytes,
      SKILL_LIMITS.bytes,
      onEvent
    );
  }

  let built: Skill;
  try {
    built = await skillEntry(entry.name, Object.fromEntries(unpacked), {
      baseUri: `${SKILL_URI_SCHEME}//`,
    });
  } catch {
    throw new SkillsRefreshError('invalid skill archive');
  }

  if (built.frontmatter.name !== entry.name) {
    throw new SkillsRefreshError(
      'skill index name does not match SKILL.md frontmatter name'
    );
  }

  const uriPrefix = `${SKILL_URI_SCHEME}//${encodeURIComponent(entry.name)}/`;
  const resourceEntries = Array.isArray(built.resources) ? built.resources : [];
  const files: SkillFile[] = resourceEntries.map((resourceEntry) => {
    const path = resourceEntry.uri
      .slice(uriPrefix.length)
      .split('/')
      .map(decodeURIComponent)
      .join('/');
    const bytes = unpacked.get(path);
    if (!bytes) {
      throw new SkillsRefreshError('skill archive contains invalid file path');
    }
    return {
      uri: resourceEntry.uri,
      path,
      bytes,
      digest: resourceEntry.digest,
      size: resourceEntry.size,
      mimeType: guessMimeType(path),
    };
  });

  return {
    uri: built.uri,
    digest: entry.digest,
    frontmatter: built.frontmatter,
    skill: built,
    files,
  };
}

/**
 * Fetches Supabase's published agent skills index, reuses matching
 * `previousSkills` by name and digest, and downloads, verifies, and unpacks
 * new or changed skill archives into addressable files for SEP-2640.
 */
export async function fetchSkillsManifestWithStats(
  options: FetchSkillsManifestOptions = {}
): Promise<SkillsManifestFetchResult> {
  const {
    indexUrl = AGENT_SKILLS_INDEX_URL,
    fetchImpl = fetch,
    userAgent,
    onEvent,
  } = options;
  const fetchTimeoutMs =
    options.fetchTimeoutMs === undefined
      ? DEFAULT_SKILLS_FETCH_TIMEOUT_MS
      : options.fetchTimeoutMs;
  assertValidFetchTimeoutMs(fetchTimeoutMs);

  const index = skillsIndexSchema.parse(
    await fetchJson(indexUrl, fetchImpl, userAgent, fetchTimeoutMs)
  );

  const seenNames = new Set<string>();
  for (const entry of index.skills) {
    if (seenNames.has(entry.name)) {
      throw new SkillsRefreshError(
        'skills index contains duplicate skill name'
      );
    }
    seenNames.add(entry.name);
  }

  const previousByName = new Map(
    options.previousSkills?.map((skill) => [skill.frontmatter.name, skill])
  );

  let fetchedArchives = 0;
  let reusedArchives = 0;

  const archivePromises = index.skills.map(async (entry) => {
    const reused = previousByName.get(entry.name);
    if (reused && reused.digest === entry.digest) {
      reusedArchives++;
      return reused;
    }

    const tarball = await downloadTarball(
      entry,
      fetchImpl,
      userAgent,
      fetchTimeoutMs
    );
    fetchedArchives++;
    const unpacked = await unpackTarball(tarball);
    return buildSkill(entry, unpacked, onEvent);
  });

  let rawSkills: (SupabaseSkill | undefined)[];
  if (options.drainBeforeReject) {
    const settled = await Promise.allSettled(archivePromises);
    const rejected = settled.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (rejected) {
      throw rejected.reason;
    }
    rawSkills = settled.map(
      (result) =>
        (result as PromiseFulfilledResult<SupabaseSkill | undefined>).value
    );
  } else {
    rawSkills = await Promise.all(archivePromises);
  }

  const skills = rawSkills.filter(
    (skill): skill is SupabaseSkill => skill !== undefined
  );
  return {
    manifest: { skills, fetchedAt: Date.now() },
    fetchedArchives,
    reusedArchives,
  };
}

export async function fetchSkillsManifest(
  options: FetchSkillsManifestOptions = {}
): Promise<SkillsManifest> {
  return (await fetchSkillsManifestWithStats(options)).manifest;
}
