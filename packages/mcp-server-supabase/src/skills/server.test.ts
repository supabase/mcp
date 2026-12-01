import { format } from 'node:util';
import type { Client } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import {
  SKILLS_EXTENSION_ID,
  SKILLS_GET_METHOD,
  SKILLS_LIST_METHOD,
} from '@modelcontextprotocol/core/ext/skills';
import {
  EXTENSION_ID as APPS_EXTENSION_ID,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { createServerHarness } from '../../test/server-harness.js';
import {
  CREATE_PROJECT_UI_URI,
  getAppResources,
} from '../resources/app-resources.js';
import { AGENT_SKILLS_INDEX_URL, DEFAULT_SKILLS_TTL_MS } from './constants.js';
import { createSkillsServerConfig } from './mcp.js';
import {
  clearSharedSkillsProviders,
  createSkillsProvider,
} from './provider.js';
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
const SKILL_MD =
  '---\nname: alpha\ndescription: The alpha skill.\nlicense: MIT\nmetadata:\n  author: supabase\n  version: "1.0.0"\n---\n\nHello';
const SKILL_URI = 'skill://alpha/SKILL.md';
const FOO_URI = 'skill://alpha/references/foo.md';

const APPS_CLIENT_CAPABILITIES = {
  extensions: {
    [APPS_EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] },
  },
};

const harness = createServerHarness();

beforeEach(() => harness.reset());
afterEach(() => harness.close());

async function skillsOptions(
  options: {
    skillMdText?: string;
    ttlMs?: number;
    extraFiles?: Record<string, string | Uint8Array>;
  } = {}
) {
  const { skillMdText = SKILL_MD, ttlMs, extraFiles } = options;
  const tarball = await buildTarball({
    'SKILL.md': skillMdText,
    'references/foo.md': '# Foo',
    ...extraFiles,
  });
  return {
    fetchImpl: createIndexFetch([{ name: 'alpha', tarball }]),
    ...(ttlMs !== undefined ? { ttlMs } : {}),
  };
}

/** Raw wire result, without the SDK's era-specific result schemas. */
function rawRequest(client: Client, method: string, params = {}) {
  return client.request({ method, params }, z.looseObject({}));
}

const eras = [
  {
    era: '2025-11-25',
    connect: async () =>
      (await harness.setup({ skills: await skillsOptions() })).client,
    cacheFields: {},
  },
  {
    era: '2026-07-28',
    connect: async () =>
      (await harness.setupModern({ skills: await skillsOptions() })).client,
    cacheFields: { ttlMs: DEFAULT_SKILLS_TTL_MS, cacheScope: 'public' },
  },
] as const;

describe.each(eras)(
  'skills over MCP ($era)',
  ({ era, connect, cacheFields }) => {
    it('advertises skills alongside resources, serves list/get/read, verifies digests, and gates cache fields by era', async () => {
      const client = await connect();
      expect(client.getNegotiatedProtocolVersion()).toBe(era);
      const skills = new SkillsClient(client);
      expect(skills.supported).toBe(true);
      expect(client.getServerCapabilities()?.resources).toBeDefined();

      const rawList = await rawRequest(client, SKILLS_LIST_METHOD);
      const rawGet = await rawRequest(client, SKILLS_GET_METHOD, {
        uri: SKILL_URI,
      });
      if (era === '2026-07-28') {
        expect(rawList).toMatchObject(cacheFields);
        expect(rawGet).toMatchObject(cacheFields);
      } else {
        expect(rawList).not.toHaveProperty('ttlMs');
        expect(rawList).not.toHaveProperty('cacheScope');
        expect(rawGet).not.toHaveProperty('ttlMs');
        expect(rawGet).not.toHaveProperty('cacheScope');
      }

      const listed = await skills.list();
      expect(listed.skills).toHaveLength(1);
      expect(listed.skills[0]).toMatchObject({
        uri: SKILL_URI,
        frontmatter: { name: 'alpha', description: 'The alpha skill.' },
      });

      const { skill } = await skills.get(SKILL_URI);
      expect(
        Array.isArray(skill.resources)
          ? skill.resources.map((r) => r.uri)
          : undefined
      ).toEqual([SKILL_URI, FOO_URI]);

      const unknownError = await skills
        .get('skill://missing/SKILL.md')
        .catch((e: unknown) => e);
      expect(unknownError).toBeInstanceOf(ProtocolError);
      expect(unknownError).toMatchObject({
        code: ProtocolErrorCode.InvalidParams,
      });

      const manifest = await skills.read(skill);
      expect(manifest).toMatchObject({ uri: SKILL_URI, verified: true });
      expect(manifest.text).toBe(SKILL_MD);

      const ref = await skills.read(skill, 'references/foo.md');
      expect(ref).toMatchObject({ uri: FOO_URI, verified: true });
      expect(ref.text).toBe('# Foo');
    });
  }
);

describe('skills alongside MCP Apps (2026-07-28)', () => {
  it.each([
    { apps: false, skills: false },
    { apps: true, skills: false },
    { apps: false, skills: true },
    { apps: true, skills: true },
  ])(
    'apps $apps, skills $skills: extensions and resources coexist and refresh cleanly',
    async ({ apps, skills }) => {
      let nowMs = 1_000;
      let indexFetches = 0;
      let updated = false;
      let betaDownloaded = false;
      let resolveRefreshed!: () => void;
      const refreshedGate = new Promise<void>((r) => {
        resolveRefreshed = r;
      });
      const alphaTar = await buildTarball({
        'SKILL.md': skillMd('alpha'),
        'references/foo.md': '# Foo\n',
      });
      const betaTar = await buildTarball({ 'SKILL.md': skillMd('beta') });
      const fetchImpl = createFakeFetch({
        [INDEX_URL]: () => {
          indexFetches++;
          const tar = updated ? betaTar : alphaTar;
          const name = updated ? 'beta' : 'alpha';
          return jsonResponse({
            skills: [
              {
                name,
                type: 'archive',
                description: name,
                url: `https://example.com/${name}.tar.gz`,
                digest: sha256(tar),
              },
            ],
          });
        },
        'https://example.com/alpha.tar.gz': () => binaryResponse(alphaTar),
        'https://example.com/beta.tar.gz': () => {
          betaDownloaded = true;
          return binaryResponse(betaTar);
        },
      });

      const { client } = await harness.setupModern({
        experimentalApps: apps,
        skills: skills
          ? {
              fetchImpl,
              ttlMs: 100,
              now: () => {
                if (betaDownloaded) resolveRefreshed();
                return nowMs;
              },
            }
          : undefined,
        clientCapabilities: APPS_CLIENT_CAPABILITIES,
      });

      const extensions = Object.keys(
        client.getServerCapabilities()?.extensions ?? {}
      ).sort();
      expect(extensions).toEqual(
        [
          ...(apps ? [APPS_EXTENSION_ID] : []),
          ...(skills ? [SKILLS_EXTENSION_ID] : []),
        ].sort()
      );
      if (!apps && !skills) {
        expect(client.getServerCapabilities()?.resources).toBeUndefined();
        return;
      }

      const viewUris = getAppResources()
        .map((v) => v.uri)
        .sort();
      const uris = (await client.listResources()).resources.map((r) => r.uri);
      expect(uris.filter((u) => viewUris.includes(u)).sort()).toEqual(
        apps ? viewUris : []
      );
      expect(uris.includes(SKILL_URI)).toBe(skills);
      expect(indexFetches).toBe(skills ? 1 : 0);

      updated = true;
      nowMs = 1_500;
      expect(
        (await client.listResources()).resources
          .map((r) => r.uri)
          .includes(SKILL_URI)
      ).toBe(skills);
      if (skills) await refreshedGate;

      const afterUris = (await client.listResources()).resources.map(
        (r) => r.uri
      );
      expect(afterUris.includes('skill://beta/SKILL.md')).toBe(skills);
      expect(afterUris.includes(SKILL_URI)).toBe(false);
    }
  );

  it('reads bundled app views while skills discovery is stalled and still lists apps when discovery fails', async () => {
    let fetchStarted!: () => void;
    const started = new Promise<void>((r) => {
      fetchStarted = r;
    });
    let releaseFetch!: () => void;
    const stalled = new Promise<void>((r) => {
      releaseFetch = r;
    });

    const { client } = await harness.setupModern({
      experimentalApps: true,
      skills: {
        indexUrl: 'https://example.test/index.json?token=secret-key',
        fetchTimeoutMs: 0,
        fetchImpl: (async () => {
          fetchStarted();
          await stalled;
          return new Response('unavailable', { status: 503 });
        }) as typeof fetch,
      },
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const inflight = rawRequest(client, SKILLS_LIST_METHOD).catch(() => {});
    try {
      await started;
      expect(
        (await client.readResource({ uri: CREATE_PROJECT_UI_URI })).contents
      ).toHaveLength(1);

      releaseFetch();
      await inflight;
      expect(
        (await client.listResources()).resources.map((r) => r.uri).sort()
      ).toEqual(
        getAppResources()
          .map((v) => v.uri)
          .sort()
      );
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      releaseFetch();
      await inflight;
      errorSpy.mockRestore();
    }
  });

  it('advertises ttlMs 0 on stale SWR metadata and recovers via refetch after same-URI update', async () => {
    const v1Md = skillMd('alpha', 'v1', 'v1 body');
    const v2Md = skillMd('alpha', 'v2', 'v2 updated body');
    const v1Tar = await buildTarball({ 'SKILL.md': v1Md });
    const v2Tar = await buildTarball({ 'SKILL.md': v2Md });

    let nowMs = 1_000;
    let version: 'v1' | 'v2' = 'v1';
    let v2Downloaded = false;
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((r) => {
      releaseRefresh = r;
    });
    let resolveV2Cached!: () => void;
    const v2Cached = new Promise<void>((r) => {
      resolveV2Cached = r;
    });

    const { client } = await harness.setupModern({
      skills: {
        ttlMs: 100,
        responseTtlMs: 60_000,
        now: () => {
          if (v2Downloaded) resolveV2Cached();
          return nowMs;
        },
        fetchImpl: createFakeFetch({
          [INDEX_URL]: async () => {
            if (version === 'v2') await refreshGate;
            const tar = version === 'v2' ? v2Tar : v1Tar;
            return jsonResponse({
              skills: [
                {
                  name: 'alpha',
                  type: 'archive',
                  description: version,
                  url: `https://example.com/alpha-${version}.tar.gz`,
                  digest: sha256(tar),
                },
              ],
            });
          },
          'https://example.com/alpha-v1.tar.gz': () => binaryResponse(v1Tar),
          'https://example.com/alpha-v2.tar.gz': () => {
            v2Downloaded = true;
            return binaryResponse(v2Tar);
          },
        }),
      },
    });
    const skills = new SkillsClient(client);

    expect((await skills.list()).ttlMs).toBe(60_000);

    version = 'v2';
    nowMs = 1_200;
    const staleList = await skills.list();
    expect(staleList.ttlMs).toBe(0);
    expect((await skills.get(SKILL_URI)).ttlMs).toBe(0);

    releaseRefresh();
    await v2Cached;

    await expect(skills.read(staleList.skills[0]!)).rejects.toThrow();
    const refreshed = await skills.get(SKILL_URI);
    expect(refreshed.ttlMs).toBe(60_000);
    expect((await skills.read(refreshed.skill)).text).toBe(v2Md);
  });
});

describe('skills verification, cache options, errors, and redaction', () => {
  it('verifies UTF-8 BOM, binary assets, special URI characters, and mixed-case scheme reads', async () => {
    const bomSkillMd = `\uFEFF${SKILL_MD}`;
    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const { client } = await harness.setupModern({
      skills: await skillsOptions({
        skillMdText: bomSkillMd,
        extraFiles: {
          'assets/logo.bin': pngHeader,
          'references/guide#v1 100%.md': '# Special\n',
        },
      }),
    });
    const skills = new SkillsClient(client);
    const { skill } = await skills.get(SKILL_URI);

    expect((await skills.read(skill)).text).toBe(bomSkillMd);
    expect((await skills.read(skill, 'assets/logo.bin')).bytes).toEqual(
      pngHeader
    );
    const specialUri = 'skill://alpha/references/guide%23v1%20100%25.md';
    expect((await skills.read(skill, specialUri)).text).toBe('# Special\n');
    expect(
      (await client.readResource({ uri: 'SKILL://alpha/SKILL.md' })).contents[0]
    ).toMatchObject({ uri: 'SKILL://alpha/SKILL.md', text: bomSkillMd });
  });

  it('shares one manifest across cacheScope and responseTtlMs', async () => {
    const base = await skillsOptions({ ttlMs: 300_000 });
    let indexFetches = 0;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        if (String(input) === INDEX_URL) indexFetches++;
        return base.fetchImpl(input, init);
      });

    clearSharedSkillsProviders();
    try {
      const { client: privateClient } = await harness.setupModern({
        skills: {
          ttlMs: 300_000,
          responseTtlMs: 0,
          cacheScope: 'private',
        },
      });
      const { client: publicClient } = await harness.setupModern({
        skills: {
          ttlMs: 300_000,
          responseTtlMs: 60_000,
          cacheScope: 'public',
        },
      });
      for (const result of [
        await rawRequest(privateClient, SKILLS_LIST_METHOD),
        await rawRequest(privateClient, SKILLS_GET_METHOD, { uri: SKILL_URI }),
      ]) {
        expect(result).toMatchObject({ ttlMs: 0, cacheScope: 'private' });
      }
      expect(await rawRequest(publicClient, SKILLS_LIST_METHOD)).toMatchObject({
        ttlMs: 60_000,
        cacheScope: 'public',
      });
      expect(indexFetches).toBe(1);

      const provider = createSkillsProvider({ fetchImpl: base.fetchImpl });
      for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, null]) {
        expect(() =>
          createSkillsServerConfig(provider, {
            responseTtlMs: bad as unknown as number,
          })
        ).toThrow(RangeError);
      }
      for (const badScope of ['shared', '', null]) {
        expect(() =>
          createSkillsServerConfig(provider, {
            cacheScope: badScope as unknown as 'public',
          })
        ).toThrow(RangeError);
      }
    } finally {
      fetchSpy.mockRestore();
      clearSharedSkillsProviders();
    }
  });

  it('returns protocol errors on 2026-07-28 and legacy error envelopes on 2025-11-25 for missing/malformed URIs and timeouts', async () => {
    const { client: modern } = await harness.setupModern({
      skills: await skillsOptions(),
    });
    for (const uri of ['skill://alpha/missing.md', 'not-a-uri']) {
      const err = await modern.readResource({ uri }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProtocolError);
      expect(err).toMatchObject({ code: ProtocolErrorCode.InvalidParams });
    }

    const { client: legacy } = await harness.setup({
      skills: await skillsOptions(),
    });
    for (const [uri, expected] of [
      [
        'skill://alpha/missing.md',
        { name: 'Error', message: 'resource not found' },
      ],
      ['not-a-uri', { name: 'TypeError', message: 'Invalid URL' }],
    ] as const) {
      expect(await rawRequest(legacy, 'resources/read', { uri })).toEqual({
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: expected }) }],
      });
    }

    const hang = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener(
          'abort',
          () => rej(init.signal?.reason),
          {
            once: true,
          }
        );
      })) as typeof fetch;

    const { client: timedModern } = await harness.setupModern({
      skills: { fetchImpl: hang, fetchTimeoutMs: 25 },
    });
    for (const call of [
      () => rawRequest(timedModern, SKILLS_LIST_METHOD),
      () => rawRequest(timedModern, SKILLS_GET_METHOD, { uri: SKILL_URI }),
      () => timedModern.readResource({ uri: SKILL_URI }),
    ]) {
      expect(await call().catch((e: unknown) => e)).toMatchObject({
        code: ProtocolErrorCode.InternalError,
      });
    }
    expect((await timedModern.listResources()).resources).toEqual([]);
  });

  it('never leaks credentials or untrusted archive/index secrets in RPC errors or console logs', async () => {
    const secret = 'synthetic-secret-token-xyz';
    const malformedFrontmatterTar = await buildTarball({
      'SKILL.md': `---\nname: alpha\ndescription: ${secret}: [unterminated\n---\n`,
    });
    const mismatchedNameTar = await buildTarball({
      'SKILL.md': skillMd(`alpha-${secret}`, 'mismatched'),
    });
    let invalidIndexArchiveDownloads = 0;

    const cases: Array<{
      name: string;
      skills: NonNullable<Parameters<typeof harness.setupModern>[0]>['skills'];
    }> = [
      {
        name: '503 with secret in indexUrl and statusText',
        skills: {
          indexUrl: `https://example.test/index.json?token=${secret}`,
          fetchImpl: (async () =>
            new Response('down', {
              status: 503,
              statusText: `Upstream ${secret}`,
            })) as typeof fetch,
        },
      },
      {
        name: 'native fetch rejection with credentials in indexUrl',
        skills: {
          indexUrl: `https://user:${secret}@127.0.0.1:1/index.json?token=${secret}`,
        },
      },
      {
        name: 'archive fetch failures (503, digest mismatch, network reject, timeout)',
        skills: {
          indexUrl: 'https://example.test/index.json',
          fetchImpl: (() => {
            let i = 0;
            const archiveUrl = `https://example.test/archive.tar.gz?token=${secret}`;
            const modes = [
              () => Promise.resolve(new Response(secret, { status: 503 })),
              () => Promise.resolve(new Response('wrong', { status: 200 })),
              () => Promise.reject(new Error(`ECONNREFUSED ${archiveUrl}`)),
              () =>
                Promise.reject(
                  new DOMException(`timed out ${archiveUrl}`, 'TimeoutError')
                ),
            ];
            return (async (input: unknown) => {
              if (String(input) === 'https://example.test/index.json') {
                return jsonResponse({
                  skills: [
                    {
                      name: 'alpha',
                      type: 'archive',
                      description: 'a',
                      url: archiveUrl,
                      digest: `sha256:${'a'.repeat(64)}`,
                    },
                  ],
                });
              }
              return modes[i++ % modes.length]!();
            }) as typeof fetch;
          })(),
        },
      },
      {
        name: 'malformed frontmatter with secret',
        skills: {
          fetchImpl: createIndexFetch([
            { name: 'alpha', tarball: malformedFrontmatterTar },
          ]),
        },
      },
      {
        name: 'mismatched frontmatter name with secret',
        skills: {
          fetchImpl: createIndexFetch([
            { name: 'alpha', tarball: mismatchedNameTar },
          ]),
        },
      },
      {
        name: 'invalid skill name in index (must not download archive)',
        skills: {
          fetchImpl: (async (input: unknown) => {
            if (String(input) === INDEX_URL) {
              return jsonResponse({
                skills: [
                  {
                    name: `https://user:${secret}@example.test/skill`,
                    type: 'archive',
                    description: 'bad',
                    url: 'https://example.test/should-not-fetch.tar.gz',
                    digest: `sha256:${'a'.repeat(64)}`,
                  },
                ],
              });
            }
            invalidIndexArchiveDownloads++;
            return new Response('should not fetch', { status: 500 });
          }) as typeof fetch,
        },
      },
    ];

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const { skills } of cases) {
        const { client } = await harness.setupModern({ skills });
        for (const call of [
          () => rawRequest(client, SKILLS_LIST_METHOD),
          () => rawRequest(client, SKILLS_GET_METHOD, { uri: SKILL_URI }),
          () => client.readResource({ uri: SKILL_URI }),
        ]) {
          const err = await call().catch((e: unknown) => e);
          expect(err).toBeInstanceOf(ProtocolError);
          expect(err).toMatchObject({ code: ProtocolErrorCode.InternalError });
          expect(format(err)).not.toContain(secret);
        }
      }
      expect(invalidIndexArchiveDownloads).toBe(0);
      for (const call of errorSpy.mock.calls) {
        expect(format(...call)).not.toContain(secret);
      }
    } finally {
      errorSpy.mockRestore();
    }
  });
});
