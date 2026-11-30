import { format } from 'node:util';
import {
  EXTENSION_ID as APPS_EXTENSION_ID,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import type { Client } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import {
  SKILLS_EXTENSION_ID,
  SKILLS_GET_METHOD,
  SKILLS_LIST_METHOD,
} from '@modelcontextprotocol/core/ext/skills';
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { createServerHarness } from '../../test/server-harness.js';
import {
  CREATE_PROJECT_UI_URI,
  getAppResources,
} from '../resources/app-resources.js';
import { AGENT_SKILLS_INDEX_URL, DEFAULT_SKILLS_TTL_MS } from './constants.js';
import { clearSharedSkillsProviders } from './provider.js';
import { buildTarball, createFakeFetch, sha256 } from './test-helpers.js';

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

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function binaryResponse(body: Buffer): Response {
  return new Response(new Uint8Array(body), { status: 200 });
}

async function skillsOptions(
  options: {
    skillMd?: string;
    ttlMs?: number;
    extraFiles?: Record<string, string | Uint8Array>;
  } = {}
) {
  const { skillMd = SKILL_MD, ttlMs, extraFiles } = options;
  const tarball = await buildTarball({
    'SKILL.md': skillMd,
    'references/foo.md': '# Foo',
    ...extraFiles,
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

  return { fetchImpl, ...(ttlMs !== undefined ? { ttlMs } : {}) };
}

/** The raw wire result, without the SDK's era-specific result schemas. */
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
    it('advertises the skills extension alongside resources', async () => {
      const client = await connect();
      expect(client.getNegotiatedProtocolVersion()).toBe(era);
      expect(new SkillsClient(client).supported).toBe(true);
      expect(client.getServerCapabilities()?.resources).toBeDefined();
    });

    it('lists the skill published at the discovery index', async () => {
      const { skills, invalid } = await new SkillsClient(
        await connect()
      ).list();

      expect(invalid).toEqual([]);
      expect(skills).toHaveLength(1);
      expect(skills[0]).toMatchObject({
        uri: SKILL_URI,
        frontmatter: {
          name: 'alpha',
          description: 'The alpha skill.',
          license: 'MIT',
          metadata: { author: 'supabase', version: '1.0.0' },
        },
      });
      expect(skills[0]?.resources).not.toBe('dynamic');
    });

    it('resolves a single skill by uri, including files not in the frontmatter', async () => {
      const { skill } = await new SkillsClient(await connect()).get(SKILL_URI);

      const uris = Array.isArray(skill.resources)
        ? skill.resources.map((resource) => resource.uri).sort()
        : [];
      expect(uris).toEqual([SKILL_URI, FOO_URI]);
    });

    it('rejects an unknown skill uri with -32602', async () => {
      const skills = new SkillsClient(await connect());
      await expect(
        skills.get('skill://does-not-exist/SKILL.md')
      ).rejects.toMatchObject({ code: -32602 });
    });

    it('serves file bytes over resources/read that verify against the skill entry', async () => {
      const skills = new SkillsClient(await connect());
      const { skill } = await skills.get(SKILL_URI);

      // `read` checks size, digest and (for SKILL.md) frontmatter, and throws
      // a SkillVerificationError on any mismatch.
      const manifest = await skills.read(skill);
      expect(manifest).toMatchObject({
        uri: SKILL_URI,
        verified: true,
        frontmatter: {
          name: 'alpha',
          description: 'The alpha skill.',
          license: 'MIT',
          metadata: { author: 'supabase', version: '1.0.0' },
        },
      });
      expect(manifest.text).toBe(SKILL_MD);

      const reference = await skills.read(skill, 'references/foo.md');
      expect(reference).toMatchObject({
        uri: FOO_URI,
        verified: true,
        text: '# Foo',
      });
    });

    it('carries cache fields only on 2026-07-28', async () => {
      const client = await connect();

      for (const result of [
        await rawRequest(client, SKILLS_LIST_METHOD),
        await rawRequest(client, SKILLS_GET_METHOD, { uri: SKILL_URI }),
      ]) {
        const carried = Object.fromEntries(
          Object.entries(result).filter(
            ([key]) => key === 'ttlMs' || key === 'cacheScope'
          )
        );
        expect(carried).toEqual(cacheFields);
      }
    });
  }
);

describe('skills alongside MCP Apps (2026-07-28)', () => {
  const cases = [
    { apps: false, skills: false },
    { apps: true, skills: false },
    { apps: false, skills: true },
    { apps: true, skills: true },
  ];

  it.each(cases)(
    'apps $apps, skills $skills: both extensions and both resource sets survive',
    async ({ apps, skills }) => {
      let nowMs = 1_000;
      let indexFetches = 0;
      let serveUpdatedCatalog = false;
      const baseTarball = await buildTarball({
        'SKILL.md':
          '---\nname: alpha\ndescription: Alpha skill.\n---\n\n# Alpha\n',
        'references/foo.md': '# Foo\n',
      });
      const updatedTarball = await buildTarball({
        'SKILL.md':
          '---\nname: beta\ndescription: Beta skill.\n---\n\n# Beta\n',
      });
      const fetchImpl = createFakeFetch({
        [AGENT_SKILLS_INDEX_URL]: () => {
          indexFetches++;
          return new Response(
            JSON.stringify({
              skills: serveUpdatedCatalog
                ? [
                    {
                      name: 'beta',
                      type: 'archive',
                      description: 'Beta skill.',
                      url: 'https://example.com/beta.tar.gz',
                      digest: sha256(updatedTarball),
                    },
                  ]
                : [
                    {
                      name: 'alpha',
                      type: 'archive',
                      description: 'Alpha skill.',
                      url: 'https://example.com/alpha.tar.gz',
                      digest: sha256(baseTarball),
                    },
                  ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        },
        'https://example.com/alpha.tar.gz': () =>
          new Response(new Uint8Array(baseTarball), { status: 200 }),
        'https://example.com/beta.tar.gz': () =>
          new Response(new Uint8Array(updatedTarball), { status: 200 }),
      });

      const { client } = await harness.setupModern({
        experimentalApps: apps,
        skills: skills
          ? { fetchImpl, ttlMs: 100, now: () => nowMs }
          : undefined,
        clientCapabilities: APPS_CLIENT_CAPABILITIES,
      });

      const capabilities = client.getServerCapabilities();
      const extensions = Object.keys(capabilities?.extensions ?? {}).sort();
      expect(extensions).toEqual(
        [
          ...(apps ? [APPS_EXTENSION_ID] : []),
          ...(skills ? [SKILLS_EXTENSION_ID] : []),
        ].sort()
      );

      if (!apps && !skills) {
        expect(capabilities?.resources).toBeUndefined();
        return;
      }

      const viewUris = getAppResources().map((view) => view.uri);
      for (const stepNow of [1_000, 1_050]) {
        nowMs = stepNow;
        const { resources } = await client.listResources();
        const uris = resources.map((resource) => resource.uri);
        expect(uris.filter((uri) => viewUris.includes(uri)).sort()).toEqual(
          apps ? [...viewUris].sort() : []
        );
        expect(uris.includes(SKILL_URI)).toBe(skills);
        expect(uris.includes(FOO_URI)).toBe(skills);
      }
      expect(indexFetches).toBe(skills ? 1 : 0);

      serveUpdatedCatalog = true;
      nowMs = 1_500;
      const refreshed = await client.listResources();
      const refreshedUris = refreshed.resources.map((resource) => resource.uri);
      expect(
        refreshedUris.filter((uri) => viewUris.includes(uri)).sort()
      ).toEqual(apps ? [...viewUris].sort() : []);
      expect(refreshedUris.includes('skill://beta/SKILL.md')).toBe(skills);
      expect(refreshedUris.includes(SKILL_URI)).toBe(false);
      expect(indexFetches).toBe(skills ? 2 : 0);
    }
  );

  it('reads bundled app views immediately while skills discovery is stalled in flight and still lists apps when discovery fails', async () => {
    let fetchCalls = 0;
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      fetchStarted = resolve;
    });
    let releaseFetch!: () => void;
    const stalled = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const fetchImpl = (async () => {
      fetchCalls++;
      fetchStarted();
      await stalled;
      return new Response('unavailable', { status: 503 });
    }) as typeof fetch;

    const { client } = await harness.setupModern({
      experimentalApps: true,
      skills: {
        indexUrl: 'https://example.test/index.json?token=secret-key',
        fetchImpl,
        fetchTimeoutMs: 0,
      },
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const inflightSkillsList = rawRequest(client, SKILLS_LIST_METHOD).catch(
      () => undefined
    );
    try {
      await started;
      expect(fetchCalls).toBe(1);

      const { contents } = await client.readResource({
        uri: CREATE_PROJECT_UI_URI,
      });
      expect(contents).toHaveLength(1);

      releaseFetch();
      await inflightSkillsList;

      const { resources } = await client.listResources();
      const uris = resources.map((resource) => resource.uri).sort();
      const viewUris = getAppResources()
        .map((view) => view.uri)
        .sort();
      expect(uris).toEqual(viewUris);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      releaseFetch();
      await inflightSkillsList;
      consoleErrorSpy.mockRestore();
    }
  });
});

describe('skills verification and cache options (2026-07-28)', () => {
  it('preserves UTF-8 BOM in SKILL.md during SkillsClient.read verification', async () => {
    const bomSkillMd = `\uFEFF${SKILL_MD}`;
    const { client } = await harness.setupModern({
      skills: await skillsOptions({ skillMd: bomSkillMd }),
    });
    const skills = new SkillsClient(client);
    const { skill } = await skills.get(SKILL_URI);

    const manifest = await skills.read(skill);
    expect(manifest).toMatchObject({
      uri: SKILL_URI,
      verified: true,
    });
    expect(manifest.text).toBe(bomSkillMd);
  });

  it('advertises custom ttlMs on 2026-07-28', async () => {
    const { client } = await harness.setupModern({
      skills: await skillsOptions({ ttlMs: 60_000 }),
    });

    for (const result of [
      await rawRequest(client, SKILLS_LIST_METHOD),
      await rawRequest(client, SKILLS_GET_METHOD, { uri: SKILL_URI }),
    ]) {
      expect(result).toMatchObject({
        ttlMs: 60_000,
        cacheScope: 'public',
      });
    }
  });

  it('verifies binary supporting files with unrecognized extensions', async () => {
    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const { client } = await harness.setupModern({
      skills: await skillsOptions({
        extraFiles: { 'assets/logo.bin': pngHeader },
      }),
    });
    const skills = new SkillsClient(client);
    const { skill } = await skills.get(SKILL_URI);

    const file = await skills.read(skill, 'assets/logo.bin');
    expect(file).toMatchObject({
      uri: 'skill://alpha/assets/logo.bin',
      verified: true,
    });
    expect(file.bytes).toEqual(pngHeader);
  });

  it('emits private cacheScope and zero responseTtlMs while caching manifest server-side', async () => {
    const base = await skillsOptions({ ttlMs: 300_000 });
    let indexFetches = 0;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === INDEX_URL) {
          indexFetches++;
        }
        return base.fetchImpl(input, init);
      });

    clearSharedSkillsProviders();
    try {
      const { client } = await harness.setupModern({
        skills: {
          ttlMs: 300_000,
          responseTtlMs: 0,
          cacheScope: 'private',
        },
      });

      const first = await rawRequest(client, SKILLS_LIST_METHOD);
      const second = await rawRequest(client, SKILLS_LIST_METHOD);
      const detail = await rawRequest(client, SKILLS_GET_METHOD, {
        uri: SKILL_URI,
      });

      for (const result of [first, second, detail]) {
        expect(result).toMatchObject({
          ttlMs: 0,
          cacheScope: 'private',
        });
      }
      expect(indexFetches).toBe(1);
    } finally {
      fetchSpy.mockRestore();
      clearSharedSkillsProviders();
    }
  });

  it('rejects reading a skill uri with a ProtocolError when discovery returns 503', async () => {
    const fetchImpl = (async () =>
      new Response('unavailable', { status: 503 })) as typeof fetch;

    const { client } = await harness.setupModern({
      skills: { fetchImpl },
    });

    const error = await client
      .readResource({ uri: SKILL_URI })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProtocolError);
    expect(error).toMatchObject({ code: ProtocolErrorCode.InternalError });
  });

  it('rejects reading a missing skill uri with InvalidParams on 2026-07-28', async () => {
    const { client } = await harness.setupModern({
      skills: await skillsOptions(),
    });

    const error = await client
      .readResource({ uri: 'skill://alpha/missing.md' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProtocolError);
    expect(error).toMatchObject({ code: ProtocolErrorCode.InvalidParams });
  });

  it('rejects reading a malformed resource uri with InvalidParams on 2026-07-28', async () => {
    const { client } = await harness.setupModern({
      skills: await skillsOptions(),
    });

    const error = await client
      .readResource({ uri: 'not-a-uri' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProtocolError);
    expect(error).toMatchObject({ code: ProtocolErrorCode.InvalidParams });
  });

  it.each([
    {
      uri: 'skill://alpha/missing.md',
      expected: { name: 'Error', message: 'resource not found' },
    },
    {
      uri: 'ui://supabase/nonexistent',
      expected: { name: 'Error', message: 'resource not found' },
    },
    {
      uri: 'not-a-uri',
      expected: { name: 'TypeError', message: 'Invalid URL' },
    },
  ])(
    'preserves the exact legacy resource error payload on 2025-11-25 for $uri',
    async ({ uri, expected }) => {
      const { client } = await harness.setup({
        skills: await skillsOptions(),
      });

      const raw = await rawRequest(client, 'resources/read', { uri });
      expect(raw).toEqual({
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({ error: expected }),
          },
        ],
      });
    }
  );

  it.each([
    {
      era: '2026-07-28' as const,
      setup: (opts: {
        skills: { fetchImpl: typeof fetch; fetchTimeoutMs: number };
      }) => harness.setupModern(opts),
    },
    {
      era: '2025-11-25' as const,
      setup: (opts: {
        skills: { fetchImpl: typeof fetch; fetchTimeoutMs: number };
      }) => harness.setup(opts),
    },
  ])(
    'handles discovery timeouts across skills and resource methods on $era',
    async ({ era, setup }) => {
      const fetchImpl = ((_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) {
            return;
          }
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        })) as typeof fetch;

      const { client } = await setup({
        skills: { fetchImpl, fetchTimeoutMs: 25 },
      });

      const rpcCalls = [
        () => rawRequest(client, SKILLS_LIST_METHOD),
        () => rawRequest(client, SKILLS_GET_METHOD, { uri: SKILL_URI }),
        ...(era === '2026-07-28'
          ? [() => client.readResource({ uri: SKILL_URI })]
          : []),
      ];

      for (const call of rpcCalls) {
        const error = await call().catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ProtocolError);
        expect(error).toMatchObject({ code: ProtocolErrorCode.InternalError });
      }

      if (era === '2025-11-25') {
        const raw = await rawRequest(client, 'resources/read', {
          uri: SKILL_URI,
        });
        expect(raw).toMatchObject({ isError: true });
      }

      expect((await client.listResources()).resources).toEqual([]);
      expect((await client.listResourceTemplates()).resourceTemplates).toEqual(
        []
      );
    }
  );

  it('does not leak credentials from indexUrl in RPC errors or logs when discovery returns 503', async () => {
    const secretToken = 'synthetic-secret-token-xyz';
    const fetchImpl = (async () =>
      new Response('unavailable', {
        status: 503,
        statusText: `Upstream error for ${secretToken}`,
      })) as typeof fetch;

    const { client } = await harness.setupModern({
      skills: {
        indexUrl: `https://example.test/index.json?token=${secretToken}`,
        fetchImpl,
      },
    });

    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      const calls = [
        () => rawRequest(client, SKILLS_LIST_METHOD),
        () => rawRequest(client, SKILLS_GET_METHOD, { uri: SKILL_URI }),
        () => client.readResource({ uri: SKILL_URI }),
      ];

      for (const call of calls) {
        const error = await call().catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ProtocolError);
        expect(error).toMatchObject({ code: ProtocolErrorCode.InternalError });
        expect(format(error)).not.toContain(secretToken);
      }

      for (const call of consoleErrorSpy.mock.calls) {
        expect(format(...call)).not.toContain(secretToken);
      }
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('does not leak credentials from indexUrl on native fetch rejection', async () => {
    const secretToken = 'synthetic-native-secret-xyz';
    const { client } = await harness.setupModern({
      skills: {
        indexUrl: `https://user:${secretToken}@127.0.0.1:1/index.json?token=${secretToken}`,
      },
    });

    const calls = [
      () => rawRequest(client, SKILLS_LIST_METHOD),
      () => rawRequest(client, SKILLS_GET_METHOD, { uri: SKILL_URI }),
      () => client.readResource({ uri: SKILL_URI }),
    ];

    for (const call of calls) {
      const error = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ProtocolError);
      expect(error).toMatchObject({ code: ProtocolErrorCode.InternalError });
      expect(format(error)).not.toContain(secretToken);
    }
  });

  it('does not leak credentials from malformed archive names on archive fetch failures', async () => {
    const secretToken = 'synthetic-archive-name-secret-789';
    const indexUrl = 'https://example.test/index.json';
    const archiveUrl = `https://example.test/archive.tar.gz?token=${secretToken}`;
    const indexBody = JSON.stringify({
      skills: [
        {
          name: `https://user:${secretToken}@example.test/skill`,
          type: 'archive',
          description: 'Malformed name entry',
          url: archiveUrl,
          digest: `sha256:${'a'.repeat(64)}`,
        },
      ],
    });

    const archiveModes = [
      () => Promise.resolve(new Response(secretToken, { status: 503 })),
      () => Promise.resolve(new Response('wrong bytes', { status: 200 })),
      () => Promise.reject(new Error(`connect ECONNREFUSED ${archiveUrl}`)),
      () =>
        Promise.reject(
          new DOMException(`timed out ${archiveUrl}`, 'TimeoutError')
        ),
    ];

    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      for (const failArchive of archiveModes) {
        const fetchImpl = (async (input: unknown) => {
          if (String(input) === indexUrl) {
            return new Response(indexBody, {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return failArchive();
        }) as typeof fetch;

        const { client } = await harness.setupModern({
          skills: { indexUrl, fetchImpl },
        });

        const calls = [
          () => rawRequest(client, SKILLS_LIST_METHOD),
          () => rawRequest(client, SKILLS_GET_METHOD, { uri: SKILL_URI }),
          () => client.readResource({ uri: SKILL_URI }),
        ];
        for (const call of calls) {
          const error = await call().catch((caught: unknown) => caught);
          expect(error).toBeInstanceOf(ProtocolError);
          expect(error).toMatchObject({
            code: ProtocolErrorCode.InternalError,
          });
          expect(format(error)).not.toContain(secretToken);
        }
      }

      for (const call of consoleErrorSpy.mock.calls) {
        expect(format(...call)).not.toContain(secretToken);
      }
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('returns empty resources from resources/list when skills discovery fails without Apps capability', async () => {
    const fetchImpl = (async () =>
      new Response('unavailable', { status: 503 })) as typeof fetch;
    const { client } = await harness.setupModern({
      skills: { fetchImpl },
    });

    const { resources } = await client.listResources();
    expect(resources).toEqual([]);

    await expect(client.readResource({ uri: SKILL_URI })).rejects.toMatchObject(
      {
        code: ProtocolErrorCode.InternalError,
      }
    );
  });

  it('does not leak secrets from malformed archive frontmatter over JSON-RPC', async () => {
    const secretToken = 'synthetic-frontmatter-secret-901';
    const tarball = await buildTarball({
      'SKILL.md': `---\nname: alpha\ndescription: "unterminated https://user:${secretToken}@example.test\n---\n\nBody\n`,
    });
    const archiveUrl = 'https://example.test/bad-frontmatter.tar.gz';
    const fetchImpl = createFakeFetch({
      [AGENT_SKILLS_INDEX_URL]: () =>
        new Response(
          JSON.stringify({
            skills: [
              {
                name: 'alpha',
                type: 'archive',
                description: 'Malformed frontmatter skill',
                url: archiveUrl,
                digest: sha256(tarball),
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
      [archiveUrl]: () =>
        new Response(new Uint8Array(tarball), { status: 200 }),
    });

    const { client } = await harness.setupModern({
      skills: { fetchImpl },
    });

    const calls = [
      () => rawRequest(client, SKILLS_LIST_METHOD),
      () => rawRequest(client, SKILLS_GET_METHOD, { uri: SKILL_URI }),
      () => client.readResource({ uri: SKILL_URI }),
    ];
    for (const call of calls) {
      const error = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ProtocolError);
      expect(error).toMatchObject({ code: ProtocolErrorCode.InternalError });
      expect(format(error)).not.toContain(secretToken);
    }
  });

  it('does not leak secrets from mismatched frontmatter names over JSON-RPC', async () => {
    const secretToken = 'synthetic-mismatch-name-secret-654';
    const tarball = await buildTarball({
      'SKILL.md': `---\nname: https://user:${secretToken}@example.test/skill\ndescription: Mismatched name\n---\n\nBody\n`,
    });
    const archiveUrl = 'https://example.test/mismatched-name.tar.gz';
    const fetchImpl = createFakeFetch({
      [AGENT_SKILLS_INDEX_URL]: () =>
        new Response(
          JSON.stringify({
            skills: [
              {
                name: 'alpha',
                type: 'archive',
                description: 'Mismatched name skill',
                url: archiveUrl,
                digest: sha256(tarball),
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
      [archiveUrl]: () =>
        new Response(new Uint8Array(tarball), { status: 200 }),
    });

    const { client } = await harness.setupModern({
      skills: { fetchImpl },
    });

    const calls = [
      () => rawRequest(client, SKILLS_LIST_METHOD),
      () => rawRequest(client, SKILLS_GET_METHOD, { uri: SKILL_URI }),
      () => client.readResource({ uri: SKILL_URI }),
    ];
    for (const call of calls) {
      const error = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ProtocolError);
      expect(error).toMatchObject({ code: ProtocolErrorCode.InternalError });
      expect(format(error)).not.toContain(secretToken);
    }
  });

  it('redacts invalid skill names in limit-skip logs for file count and byte size', async () => {
    const secretToken = 'synthetic-limit-name-secret-345';
    const invalidName = `https://user:${secretToken}@example.test/skill`;
    const manyFiles: Record<string, string> = {
      'SKILL.md': '---\nname: alpha\ndescription: Too many files.\n---\n',
    };
    for (let i = 0; i < 512; i++) {
      manyFiles[`files/f${i}.txt`] = 'x';
    }
    const manyFilesTarball = await buildTarball(manyFiles);
    const hugeFileTarball = await buildTarball({
      'SKILL.md': '---\nname: alpha\ndescription: Too large.\n---\n',
      'blob.txt': 'a'.repeat(16 * 1024 * 1024 + 1),
    });

    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      for (const tarball of [manyFilesTarball, hugeFileTarball]) {
        const archiveUrl = 'https://example.test/oversized.tar.gz';
        const fetchImpl = createFakeFetch({
          [AGENT_SKILLS_INDEX_URL]: () =>
            new Response(
              JSON.stringify({
                skills: [
                  {
                    name: invalidName,
                    type: 'archive',
                    description: 'Oversized skill',
                    url: archiveUrl,
                    digest: sha256(tarball),
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            ),
          [archiveUrl]: () =>
            new Response(new Uint8Array(tarball), { status: 200 }),
        });

        const { client } = await harness.setupModern({
          skills: { fetchImpl },
        });
        const listed = await rawRequest(client, SKILLS_LIST_METHOD);
        expect(listed).toMatchObject({ skills: [] });
      }

      expect(consoleErrorSpy).toHaveBeenCalledTimes(2);
      for (const call of consoleErrorSpy.mock.calls) {
        const message = format(...call);
        expect(message).toContain('"<invalid>"');
        expect(message).not.toContain(secretToken);
      }
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('reads a skill resource with a mixed-case scheme URI', async () => {
    const { client } = await harness.setupModern({
      skills: await skillsOptions(),
    });

    const { contents } = await client.readResource({
      uri: 'SKILL://alpha/SKILL.md',
    });
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ text: SKILL_MD });
  });
});
