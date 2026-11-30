import { createHash } from 'node:crypto';
import { SKILL_LIMITS } from '@modelcontextprotocol/core/ext/skills';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_SKILLS_INDEX_URL } from './constants.js';
import {
  fetchSkillsManifest,
  MAX_SKILLS_FETCH_TIMEOUT_MS,
  parseSkillFrontmatter,
} from './manifest.js';
import { buildTarball, createFakeFetch, sha256 } from './test-helpers.js';

const INDEX_URL = AGENT_SKILLS_INDEX_URL;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function binaryResponse(body: Buffer): Response {
  return new Response(new Uint8Array(body), { status: 200 });
}

describe('fetchSkillsManifest', () => {
  it('downloads, verifies, and unpacks every skill into addressable files with digests', async () => {
    const skillMdText =
      '---\nname: alpha\ndescription: The alpha skill.\nlicense: MIT\nmetadata:\n  author: supabase\n  version: "1.0.0"\n---\n\nHello';
    const tarball = await buildTarball({
      'SKILL.md': skillMdText,
      'references/foo.md': '# Foo',
    });
    const digest = sha256(tarball);

    const fetchImpl = createFakeFetch({
      [INDEX_URL]: () =>
        jsonResponse({
          skills: [
            {
              name: 'alpha',
              type: 'archive',
              description: 'The alpha skill.',
              url: 'https://example.com/alpha.tar.gz',
              digest,
            },
          ],
        }),
      'https://example.com/alpha.tar.gz': () => binaryResponse(tarball),
    });

    const manifest = await fetchSkillsManifest({ fetchImpl });

    expect(manifest.skills).toHaveLength(1);
    const skill = manifest.skills[0]!;
    expect(skill.uri).toBe('skill://alpha/SKILL.md');
    expect(skill.frontmatter).toEqual({
      name: 'alpha',
      description: 'The alpha skill.',
      license: 'MIT',
      metadata: {
        author: 'supabase',
        version: '1.0.0',
      },
    });

    const paths = skill.files.map((file) => file.path).sort();
    expect(paths).toEqual(['SKILL.md', 'references/foo.md']);

    const skillMd = skill.files.find((file) => file.path === 'SKILL.md')!;
    expect(skillMd.uri).toBe('skill://alpha/SKILL.md');
    expect(skillMd.digest).toBe(
      `sha256:${createHash('sha256').update(skillMdText).digest('hex')}`
    );
    expect(skillMd.size).toBe(Buffer.byteLength(skillMdText));

    const reference = skill.files.find(
      (file) => file.path === 'references/foo.md'
    )!;
    expect(reference.uri).toBe('skill://alpha/references/foo.md');
    expect(reference.mimeType).toBe('text/markdown');
  });

  it('rejects a skill archive whose bytes do not match the published digest', async () => {
    const tarball = await buildTarball({ 'SKILL.md': 'hello' });

    const fetchImpl = createFakeFetch({
      [INDEX_URL]: () =>
        jsonResponse({
          skills: [
            {
              name: 'alpha',
              type: 'archive',
              description: 'The alpha skill.',
              url: 'https://example.com/alpha.tar.gz',
              digest: `sha256:${'0'.repeat(64)}`,
            },
          ],
        }),
      'https://example.com/alpha.tar.gz': () => binaryResponse(tarball),
    });

    await expect(fetchSkillsManifest({ fetchImpl })).rejects.toThrow(
      /digest mismatch/
    );
  });

  it('rejects an archive with no SKILL.md file', async () => {
    const tarball = await buildTarball({ 'references/foo.md': '# Foo' });
    const digest = sha256(tarball);

    const fetchImpl = createFakeFetch({
      [INDEX_URL]: () =>
        jsonResponse({
          skills: [
            {
              name: 'alpha',
              type: 'archive',
              description: 'The alpha skill.',
              url: 'https://example.com/alpha.tar.gz',
              digest,
            },
          ],
        }),
      'https://example.com/alpha.tar.gz': () => binaryResponse(tarball),
    });

    await expect(fetchSkillsManifest({ fetchImpl })).rejects.toThrow(
      /does not contain a SKILL\.md/
    );
  });

  it('rejects an archive whose SKILL.md name does not match the index entry', async () => {
    const tarball = await buildTarball({
      'SKILL.md': '---\nname: beta\ndescription: Different name.\n---\n\nHi',
    });
    const digest = sha256(tarball);

    const fetchImpl = createFakeFetch({
      [INDEX_URL]: () =>
        jsonResponse({
          skills: [
            {
              name: 'alpha',
              type: 'archive',
              description: 'The alpha skill.',
              url: 'https://example.com/alpha.tar.gz',
              digest,
            },
          ],
        }),
      'https://example.com/alpha.tar.gz': () => binaryResponse(tarball),
    });

    await expect(fetchSkillsManifest({ fetchImpl })).rejects.toThrow(
      /does not match SKILL\.md frontmatter name/
    );
  });

  it('rejects a malformed discovery index', async () => {
    const fetchImpl = createFakeFetch({
      [INDEX_URL]: () => jsonResponse({ skills: [{ name: 'alpha' }] }),
    });

    await expect(fetchSkillsManifest({ fetchImpl })).rejects.toThrow();
  });

  it('surfaces a non-OK response fetching the index', async () => {
    const fetchImpl = createFakeFetch({
      [INDEX_URL]: () => new Response('nope', { status: 500 }),
    });

    await expect(fetchSkillsManifest({ fetchImpl })).rejects.toThrow(
      /failed to fetch/
    );
  });

  describe('a skill exceeding a practical per-skill limit', () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {
        // silence expected warning output during this test
      });
    });

    afterEach(() => {
      consoleErrorSpy.mockRestore();
    });

    // SEP-2640 says servers SHOULD NOT exceed these limits, but explicitly does
    // not forbid it: hosts MUST support skills up to the limits and MAY
    // support larger ones. So an oversized skill must be skipped with a
    // warning, never thrown as a hard error, and must not prevent other,
    // properly-sized skills from being served.
    it.each([
      {
        limit: 'bytes',
        files: {
          'SKILL.md': '---\nname: huge\ndescription: Huge skill.\n---\n\nHi',
          'references/big.bin': 'x'.repeat(SKILL_LIMITS.bytes + 1),
        },
      },
      {
        limit: 'files',
        files: Object.fromEntries([
          ['SKILL.md', '---\nname: huge\ndescription: Huge skill.\n---\n\nHi'],
          ...Array.from({ length: SKILL_LIMITS.files }, (_, i) => [
            `references/${i}.md`,
            `# ${i}`,
          ]),
        ]),
      },
    ])(
      'over the $limit limit is skipped with a logged warning, without rejecting the whole manifest',
      async ({ files }) => {
        const oversizedTarball = await buildTarball(files);
        const oversizedDigest = sha256(oversizedTarball);

        const okTarball = await buildTarball({
          'SKILL.md':
            '---\nname: alpha\ndescription: The alpha skill.\n---\n\nHello',
        });
        const okDigest = sha256(okTarball);

        const fetchImpl = createFakeFetch({
          [INDEX_URL]: () =>
            jsonResponse({
              skills: [
                {
                  name: 'huge',
                  type: 'archive',
                  description: 'The huge skill.',
                  url: 'https://example.com/huge.tar.gz',
                  digest: oversizedDigest,
                },
                {
                  name: 'alpha',
                  type: 'archive',
                  description: 'The alpha skill.',
                  url: 'https://example.com/alpha.tar.gz',
                  digest: okDigest,
                },
              ],
            }),
          'https://example.com/huge.tar.gz': () =>
            binaryResponse(oversizedTarball),
          'https://example.com/alpha.tar.gz': () => binaryResponse(okTarball),
        });

        const manifest = await fetchSkillsManifest({ fetchImpl });

        expect(manifest.skills.map((skill) => skill.frontmatter.name)).toEqual([
          'alpha',
        ]);
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringContaining('skipping skill "huge"')
        );
      }
    );
  });

  it('accepts fetchTimeoutMs at the 32-bit timer max', async () => {
    const fetchImpl = createFakeFetch({
      [INDEX_URL]: () => jsonResponse({ skills: [] }),
    });

    const manifest = await fetchSkillsManifest({
      fetchImpl,
      fetchTimeoutMs: MAX_SKILLS_FETCH_TIMEOUT_MS,
    });
    expect(manifest.skills).toEqual([]);
  });

  it.each([
    MAX_SKILLS_FETCH_TIMEOUT_MS + 1,
    4_294_967_296,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    null,
  ])('rejects invalid fetchTimeoutMs %s', async (fetchTimeoutMs) => {
    const fetchImpl = createFakeFetch({
      [INDEX_URL]: () => jsonResponse({ skills: [] }),
    });

    await expect(
      fetchSkillsManifest({
        fetchImpl,
        fetchTimeoutMs: fetchTimeoutMs as unknown as number,
      })
    ).rejects.toThrow(RangeError);
  });

  it('aborts stalled discovery index and archive fetches when fetchTimeoutMs elapses', async () => {
    const hangUntilAborted = (init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          return;
        }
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

    const archiveUrl = 'https://example.com/stalled.tar.gz';
    await expect(
      fetchSkillsManifest({
        fetchImpl: ((input, init) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url === INDEX_URL) {
            return Promise.resolve(
              jsonResponse({
                skills: [
                  {
                    name: 'alpha',
                    type: 'archive',
                    description: 'Alpha',
                    url: archiveUrl,
                    digest: `sha256:${'0'.repeat(64)}`,
                  },
                ],
              })
            );
          }
          return hangUntilAborted(init);
        }) as typeof fetch,
        fetchTimeoutMs: 25,
      })
    ).rejects.toThrow();
  });
});

describe('parseSkillFrontmatter', () => {
  it('parses CRLF and BOM frontmatter', () => {
    const frontmatter = parseSkillFrontmatter(
      '\uFEFF---\r\nname: alpha\r\ndescription: Alpha skill\r\nlicense: MIT\r\n---\r\n\r\nBody'
    );
    expect(frontmatter).toEqual({
      name: 'alpha',
      description: 'Alpha skill',
      license: 'MIT',
    });
  });

  it('rejects missing frontmatter delimiters', () => {
    expect(() => parseSkillFrontmatter('# No frontmatter')).toThrow(
      /must begin with/
    );
    expect(() =>
      parseSkillFrontmatter('---\nname: alpha\ndescription: unclosed')
    ).toThrow(/no closing/);
  });

  it('rejects missing required fields', () => {
    expect(() =>
      parseSkillFrontmatter('---\nname: alpha\n---\n\nMissing description')
    ).toThrow();
  });

  it.each(['.inf', '-.inf', '.nan'])(
    'rejects non-finite YAML number %s',
    (value) => {
      expect(() =>
        parseSkillFrontmatter(
          `---\nname: alpha\ndescription: Alpha skill\nmetadata:\n  score: ${value}\n---\n`
        )
      ).toThrow(/non-finite/);
    }
  );

  it('rejects circular YAML aliases', () => {
    expect(() =>
      parseSkillFrontmatter(
        '---\nname: alpha\ndescription: Alpha skill\nmetadata: &meta\n  self: *meta\n---\n'
      )
    ).toThrow(/alias/i);
  });

  it.each(['__proto__', 'constructor', 'prototype'])(
    'rejects unsafe key %s',
    (key) => {
      expect(() =>
        parseSkillFrontmatter(
          `---\nname: alpha\ndescription: Alpha skill\n${key}:\n  polluted: true\n---\n`
        )
      ).toThrow(/forbidden key/);
    }
  );

  it('rejects non-string YAML mapping keys', () => {
    expect(() =>
      parseSkillFrontmatter(
        '---\nname: alpha\ndescription: Alpha skill\nmetadata:\n  1: a\n  "1": b\n---\n'
      )
    ).toThrow(/mapping keys must be strings/);
  });
});
