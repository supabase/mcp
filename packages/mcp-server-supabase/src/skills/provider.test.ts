import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SkillsEvent } from './events.js';
import {
  AGENT_SKILLS_INDEX_URL,
  createSkillsProvider,
  SKILLS_TTL_MS,
} from './provider.js';
import {
  archiveUrl,
  buildTarball,
  createIndexFetch,
  skillMd,
  type IndexEntryInput,
} from './test-helpers.js';

afterEach(() => {
  vi.useRealTimers();
});

function setup(entries: IndexEntryInput[]) {
  const events: SkillsEvent[] = [];
  const fetchImpl = createIndexFetch(entries);
  const provider = createSkillsProvider({
    fetchImpl,
    onEvent: (event) => events.push(event),
  });
  const fetchCount = (url: string) =>
    fetchImpl.mock.calls.filter(([input]) => String(input) === url).length;
  return { provider, events, fetchImpl, fetchCount };
}

const names = (manifest: {
  skills: readonly { skill: { frontmatter: { name: string } } }[];
}) => manifest.skills.map(({ skill }) => skill.frontmatter.name);

describe('fetching skills', () => {
  it('unpacks archive files as text or blob', async () => {
    const binary = new Uint8Array([0xff, 0xfe, 0x00]);
    const { provider, events } = setup([
      {
        name: 'alpha',
        tarball: await buildTarball({
          './SKILL.md': skillMd('alpha', 'Hello'),
          'references/foo.md': '# Foo',
          'assets/logo.bin': binary,
        }),
      },
    ]);

    const { skills, stale } = await provider.getManifest();

    expect(stale).toBe(false);
    expect(skills[0]?.skill.uri).toBe('skill://alpha/SKILL.md');
    expect(Object.fromEntries(skills[0]?.files ?? [])).toEqual({
      'skill://alpha/SKILL.md': {
        mimeType: 'text/markdown',
        text: skillMd('alpha', 'Hello'),
      },
      'skill://alpha/references/foo.md': {
        mimeType: 'text/markdown',
        text: '# Foo',
      },
      'skill://alpha/assets/logo.bin': {
        mimeType: 'text/plain',
        blob: Buffer.from(binary).toString('base64'),
      },
    });
    expect(events).toEqual([
      expect.objectContaining({
        type: 'refresh_succeeded',
        background: false,
        skillCount: 1,
        fetchedArchives: 1,
        reusedArchives: 0,
      }),
    ]);
  });

  it.each([
    {
      name: 'the index returns an HTTP error',
      fetchImpl: async () => new Response(null, { status: 503 }),
      message: 'skills index fetch failed: HTTP 503',
    },
    {
      name: 'the index request times out',
      fetchImpl: async () => {
        throw new DOMException('aborted', 'TimeoutError');
      },
      message: 'skills index fetch timed out',
    },
    {
      name: 'the index is malformed',
      fetchImpl: async () => Response.json({ skills: [{ name: 'alpha' }] }),
      message: 'skills index failed schema validation',
    },
  ])('fails the refresh when $name', async ({ fetchImpl, message }) => {
    const events: SkillsEvent[] = [];
    const provider = createSkillsProvider({
      fetchImpl,
      onEvent: (event) => events.push(event),
    });

    await expect(provider.getManifest()).rejects.toThrow(message);
    expect(events).toEqual([
      expect.objectContaining({ type: 'refresh_failed', message }),
    ]);
  });

  it('rejects an archive that does not match the index digest', async () => {
    const { provider } = setup([
      {
        name: 'alpha',
        tarball: await buildTarball({ 'SKILL.md': skillMd('alpha') }),
        digest: `sha256:${'0'.repeat(64)}`,
      },
    ]);

    await expect(provider.getManifest()).rejects.toThrow(
      'skill archive digest mismatch'
    );
  });

  it('rejects an archive the SDK rejects', async () => {
    const { provider } = setup([
      {
        name: 'alpha',
        tarball: await buildTarball({ 'SKILL.md': skillMd('other-name') }),
      },
    ]);

    await expect(provider.getManifest()).rejects.toThrow(
      'invalid skill archive'
    );
  });

  it('skips skills over the SEP-2640 size limits', async () => {
    const tooManyFiles: Record<string, string> = {
      'SKILL.md': skillMd('many'),
    };
    for (let i = 0; i < 512; i++) {
      tooManyFiles[`references/${i}.md`] = '';
    }
    const { provider, events } = setup([
      { name: 'many', tarball: await buildTarball(tooManyFiles) },
      {
        name: 'big',
        tarball: await buildTarball({
          'SKILL.md': skillMd('big'),
          'data.bin': new Uint8Array(16 * 1024 * 1024),
        }),
      },
      {
        name: 'alpha',
        tarball: await buildTarball({ 'SKILL.md': skillMd('alpha') }),
      },
    ]);

    expect(names(await provider.getManifest())).toEqual(['alpha']);
    expect(events).toEqual(
      expect.arrayContaining([
        { type: 'skill_skipped', skillName: 'many', reason: 'max_files' },
        { type: 'skill_skipped', skillName: 'big', reason: 'max_bytes' },
      ])
    );
  });
});

describe('caching', () => {
  it('fetches once for concurrent and repeated calls', async () => {
    const { provider, fetchCount } = setup([
      {
        name: 'alpha',
        tarball: await buildTarball({ 'SKILL.md': skillMd('alpha') }),
      },
    ]);

    await Promise.all([provider.getManifest(), provider.getManifest()]);
    await provider.getManifest();

    expect(fetchCount(AGENT_SKILLS_INDEX_URL)).toBe(1);
    expect(fetchCount(archiveUrl('alpha'))).toBe(1);
  });

  it('serves stale while one background refresh downloads changed archives', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const entries = [
      {
        name: 'alpha',
        tarball: await buildTarball({ 'SKILL.md': skillMd('alpha') }),
      },
      {
        name: 'beta',
        tarball: await buildTarball({ 'SKILL.md': skillMd('beta', 'v1') }),
      },
    ];
    const { provider, events, fetchCount } = setup(entries);
    await provider.getManifest();

    entries[1] = {
      name: 'beta',
      tarball: await buildTarball({ 'SKILL.md': skillMd('beta', 'v2') }),
    };
    vi.advanceTimersByTime(SKILLS_TTL_MS);

    const [stale] = await Promise.all([
      provider.getManifest(),
      provider.getManifest(),
    ]);
    expect(stale.stale).toBe(true);
    expect(stale.skills[1]?.files.get('skill://beta/SKILL.md')).toMatchObject({
      text: skillMd('beta', 'v1'),
    });

    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'refresh_succeeded',
          background: true,
          fetchedArchives: 1,
          reusedArchives: 1,
        })
      )
    );
    const fresh = await provider.getManifest();
    expect(fresh.stale).toBe(false);
    expect(fresh.skills[1]?.files.get('skill://beta/SKILL.md')).toMatchObject({
      text: skillMd('beta', 'v2'),
    });
    expect(fetchCount(AGENT_SKILLS_INDEX_URL)).toBe(2);
    expect(fetchCount(archiveUrl('alpha'))).toBe(1);
    expect(fetchCount(archiveUrl('beta'))).toBe(2);
  });

  it('serves the last good skills after a failed refresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { provider, events, fetchImpl, fetchCount } = setup([
      {
        name: 'alpha',
        tarball: await buildTarball({ 'SKILL.md': skillMd('alpha') }),
      },
    ]);
    await provider.getManifest();

    fetchImpl.mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND'));
    vi.advanceTimersByTime(SKILLS_TTL_MS);

    expect(await provider.getManifest()).toMatchObject({ stale: true });
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'refresh_failed',
          background: true,
          message: 'skills index fetch failed',
        })
      )
    );

    expect(names(await provider.getManifest())).toEqual(['alpha']);
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'refresh_succeeded', background: true })
      )
    );
    expect(await provider.getManifest()).toMatchObject({ stale: false });
    expect(fetchCount(AGENT_SKILLS_INDEX_URL)).toBe(3);
  });
});
