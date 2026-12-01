import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { SKILL_LIMITS } from '@modelcontextprotocol/core/ext/skills';
import { pack as packTar } from 'tar-stream';
import { describe, expect, it, vi } from 'vitest';
import { AGENT_SKILLS_INDEX_URL } from './constants.js';
import type { SkillsEvent } from './events.js';
import {
  fetchSkillsManifest,
  MAX_SKILLS_FETCH_TIMEOUT_MS,
} from './manifest.js';
import {
  binaryResponse,
  buildTarball,
  createFakeFetch,
  createIndexFetch,
  jsonResponse,
  sha256,
  skillMd,
} from './test-helpers.js';

const INDEX_URL = AGENT_SKILLS_INDEX_URL;

function buildRawTar(
  entries: Array<{
    header: Parameters<ReturnType<typeof packTar>['entry']>[0];
    body: string;
  }>
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const packer = packTar();
    const chunks: Buffer[] = [];
    packer.on('data', (chunk: unknown) => chunks.push(chunk as Buffer));
    packer.on('error', reject);
    packer.on('end', () => resolve(gzipSync(Buffer.concat(chunks))));
    for (const { header, body } of entries) {
      packer.entry(header, body);
    }
    packer.finalize();
  });
}

describe('fetchSkillsManifest', () => {
  it('downloads, verifies, and unpacks skills into addressable files with digests', async () => {
    const skillMdText =
      '---\nname: alpha\ndescription: The alpha skill.\nlicense: MIT\nmetadata:\n  author: supabase\n  version: "1.0.0"\n---\n\nHello';
    const tarball = await buildTarball({
      'SKILL.md': skillMdText,
      'references/foo.md': '# Foo',
    });

    const manifest = await fetchSkillsManifest({
      fetchImpl: createIndexFetch([{ name: 'alpha', tarball }]),
    });

    expect(manifest.skills).toHaveLength(1);
    const skill = manifest.skills[0]!;
    expect(skill.uri).toBe('skill://alpha/SKILL.md');
    expect(skill.frontmatter).toEqual({
      name: 'alpha',
      description: 'The alpha skill.',
      license: 'MIT',
      metadata: { author: 'supabase', version: '1.0.0' },
    });
    expect(skill.files.map((f) => f.path).sort()).toEqual([
      'SKILL.md',
      'references/foo.md',
    ]);

    const root = skill.files.find((f) => f.path === 'SKILL.md')!;
    expect(root.digest).toBe(
      `sha256:${createHash('sha256').update(skillMdText).digest('hex')}`
    );
    expect(root.size).toBe(Buffer.byteLength(skillMdText));
    expect(
      skill.files.find((f) => f.path === 'references/foo.md')?.mimeType
    ).toBe('text/markdown');
  });

  it('rejects digest mismatch, invalid archives, malformed index, and HTTP errors', async () => {
    const badDigestTar = await buildTarball({ 'SKILL.md': 'hello' });
    await expect(
      fetchSkillsManifest({
        fetchImpl: createIndexFetch([
          {
            name: 'alpha',
            tarball: badDigestTar,
            digest: `sha256:${'0'.repeat(64)}`,
          },
        ]),
      })
    ).rejects.toThrow(/digest mismatch/);

    const noSkillMdTar = await buildTarball({ 'references/only.md': '# Only' });
    await expect(
      fetchSkillsManifest({
        fetchImpl: createIndexFetch([{ name: 'alpha', tarball: noSkillMdTar }]),
      })
    ).rejects.toThrow(/invalid skill archive/);

    const wrongNameTar = await buildTarball({
      'SKILL.md': skillMd('different-name'),
    });
    await expect(
      fetchSkillsManifest({
        fetchImpl: createIndexFetch([{ name: 'alpha', tarball: wrongNameTar }]),
      })
    ).rejects.toThrow(/invalid skill archive/);

    await expect(
      fetchSkillsManifest({
        fetchImpl: createFakeFetch({
          [INDEX_URL]: () => jsonResponse({ notSkills: [] }),
        }),
      })
    ).rejects.toThrow();

    await expect(
      fetchSkillsManifest({
        fetchImpl: createFakeFetch({
          [INDEX_URL]: () => new Response('boom', { status: 503 }),
        }),
      })
    ).rejects.toThrow(/503/);
  });

  it('skips skills exceeding per-skill file, byte, or gunzip ceilings without blocking valid siblings', async () => {
    const okTar = await buildTarball({ 'SKILL.md': skillMd('alpha') });
    const tooManyFilesTar = await buildTarball({
      'SKILL.md': skillMd('many'),
      ...Object.fromEntries(
        Array.from({ length: SKILL_LIMITS.files }, (_, i) => [
          `references/f${i}.md`,
          `# ${i}`,
        ])
      ),
    });
    const tooBigTar = await buildTarball({
      'SKILL.md': skillMd('huge'),
      'references/big.bin': 'x'.repeat(SKILL_LIMITS.bytes + 1),
    });
    const overGunzipTar = await buildTarball({
      'SKILL.md': skillMd('giant'),
      'references/huge.txt': 'x'.repeat(SKILL_LIMITS.bytes * 2),
    });

    const fetchImpl = createIndexFetch([
      { name: 'many', tarball: tooManyFilesTar },
      { name: 'huge', tarball: tooBigTar },
      { name: 'giant', tarball: overGunzipTar },
      { name: 'alpha', tarball: okTar },
    ]);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const manifestWithoutSink = await fetchSkillsManifest({ fetchImpl });
      expect(manifestWithoutSink.skills.map((s) => s.frontmatter.name)).toEqual(
        ['alpha']
      );
      expect(errorSpy).toHaveBeenCalledTimes(3);

      errorSpy.mockClear();
      const events: SkillsEvent[] = [];
      const manifestWithSink = await fetchSkillsManifest({
        fetchImpl,
        onEvent: (event) => events.push(event),
      });
      expect(manifestWithSink.skills.map((s) => s.frontmatter.name)).toEqual([
        'alpha',
      ]);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(events).toEqual(
        expect.arrayContaining([
          {
            type: 'skill_skipped',
            skillName: 'many',
            reason: 'max_files',
            actual: SKILL_LIMITS.files + 1,
            limit: SKILL_LIMITS.files,
          },
          expect.objectContaining({
            type: 'skill_skipped',
            skillName: 'huge',
            reason: 'max_bytes',
            limit: SKILL_LIMITS.bytes,
          }),
          expect.objectContaining({
            type: 'skill_skipped',
            skillName: 'giant',
            reason: 'max_bytes',
            limit: SKILL_LIMITS.bytes,
          }),
        ])
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('validates fetchTimeoutMs bounds and aborts stalled index and archive fetches', async () => {
    const emptyFetch = createFakeFetch({
      [INDEX_URL]: () => jsonResponse({ skills: [] }),
    });
    expect(
      (
        await fetchSkillsManifest({
          fetchImpl: emptyFetch,
          fetchTimeoutMs: MAX_SKILLS_FETCH_TIMEOUT_MS,
        })
      ).skills
    ).toEqual([]);

    for (const invalid of [
      MAX_SKILLS_FETCH_TIMEOUT_MS + 1,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      null,
    ]) {
      await expect(
        fetchSkillsManifest({
          fetchImpl: emptyFetch,
          fetchTimeoutMs: invalid as unknown as number,
        })
      ).rejects.toThrow(RangeError);
    }

    const hangUntilAborted = (init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        if (signal.aborted) {
          reject(signal.reason ?? new Error('aborted'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => reject(signal.reason ?? new Error('aborted')),
          { once: true }
        );
      });

    await expect(
      fetchSkillsManifest({
        fetchImpl: ((_input, init) => hangUntilAborted(init)) as typeof fetch,
        fetchTimeoutMs: 25,
      })
    ).rejects.toThrow();

    await expect(
      fetchSkillsManifest({
        fetchImpl: ((input, init) =>
          String(input) === INDEX_URL
            ? Promise.resolve(
                jsonResponse({
                  skills: [
                    {
                      name: 'alpha',
                      type: 'archive',
                      description: 'alpha',
                      url: 'https://example.com/stalled.tar.gz',
                      digest: `sha256:${'0'.repeat(64)}`,
                    },
                  ],
                })
              )
            : hangUntilAborted(init)) as typeof fetch,
        fetchTimeoutMs: 25,
      })
    ).rejects.toThrow();
  });

  it('reuses previousSkills only when both name and digest match', async () => {
    const alphaTar = await buildTarball({
      'SKILL.md': skillMd('alpha', 'alpha v1'),
    });
    const betaV1Tar = await buildTarball({
      'SKILL.md': skillMd('beta', 'beta v1'),
    });
    const betaV2Tar = await buildTarball({
      'SKILL.md': skillMd('beta', 'beta v2'),
    });
    const gammaTar = await buildTarball({
      'SKILL.md': skillMd('gamma', 'gamma v1'),
    });

    const initial = await fetchSkillsManifest({
      fetchImpl: createIndexFetch([
        { name: 'alpha', tarball: alphaTar },
        { name: 'beta', tarball: betaV1Tar },
      ]),
    });

    let alphaDownloads = 0;
    const next = await fetchSkillsManifest({
      previousSkills: initial.skills,
      fetchImpl: createFakeFetch({
        [INDEX_URL]: () =>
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
                description: 'beta v2',
                url: 'https://example.com/beta-v2.tar.gz',
                digest: sha256(betaV2Tar),
              },
              {
                name: 'gamma',
                type: 'archive',
                description: 'gamma',
                url: 'https://example.com/gamma.tar.gz',
                digest: sha256(gammaTar),
              },
            ],
          }),
        'https://example.com/alpha.tar.gz': () => {
          alphaDownloads++;
          return binaryResponse(alphaTar);
        },
        'https://example.com/beta-v2.tar.gz': () => binaryResponse(betaV2Tar),
        'https://example.com/gamma.tar.gz': () => binaryResponse(gammaTar),
      }),
    });

    expect(alphaDownloads).toBe(0);
    expect(next.skills[0]).toBe(initial.skills[0]);
    expect(next.skills.map((s) => s.frontmatter.description)).toEqual([
      'alpha v1',
      'beta v2',
      'gamma v1',
    ]);

    // Matching digest under a different name must not reuse the previous skill.
    await expect(
      fetchSkillsManifest({
        previousSkills: initial.skills,
        fetchImpl: createIndexFetch([
          { name: 'alpha-copy', tarball: alphaTar },
        ]),
      })
    ).rejects.toThrow(/invalid skill archive/);
  });

  it('rejects duplicate skill names before downloading archives', async () => {
    const alphaTar = await buildTarball({ 'SKILL.md': skillMd('alpha') });
    await expect(
      fetchSkillsManifest({
        fetchImpl: createFakeFetch({
          [INDEX_URL]: () =>
            jsonResponse({
              skills: [
                {
                  name: 'alpha',
                  type: 'archive',
                  description: '1',
                  url: 'https://example.com/1.tar.gz',
                  digest: sha256(alphaTar),
                },
                {
                  name: 'alpha',
                  type: 'archive',
                  description: '2',
                  url: 'https://example.com/2.tar.gz',
                  digest: sha256(alphaTar),
                },
              ],
            }),
        }),
      })
    ).rejects.toThrow(/duplicate skill name/);
  });

  it('rejects traversal, NUL PAX, and duplicate file paths inside archives', async () => {
    const traversalTar = await buildTarball({
      'SKILL.md': skillMd('alpha'),
      '../escape.md': 'nope',
    });
    await expect(
      fetchSkillsManifest({
        fetchImpl: createIndexFetch([{ name: 'alpha', tarball: traversalTar }]),
      })
    ).rejects.toThrow(/invalid file path/);

    const nulPaxTar = await buildRawTar([
      { header: { name: 'SKILL.md' }, body: skillMd('alpha') },
      {
        header: {
          name: 'references/bad.md',
          pax: { path: 'references/bad\0name.md' },
        },
        body: 'bad',
      },
    ]);
    await expect(
      fetchSkillsManifest({
        fetchImpl: createIndexFetch([{ name: 'alpha', tarball: nulPaxTar }]),
      })
    ).rejects.toThrow(/invalid file path|null byte/i);

    const dupTar = await buildRawTar([
      { header: { name: 'SKILL.md' }, body: skillMd('alpha', 'first') },
      { header: { name: './SKILL.md' }, body: skillMd('alpha', 'second') },
    ]);
    await expect(
      fetchSkillsManifest({
        fetchImpl: createIndexFetch([{ name: 'alpha', tarball: dupTar }]),
      })
    ).rejects.toThrow(/duplicate file path/);
  });
});
