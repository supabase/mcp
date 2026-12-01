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
import { ProtocolErrorCode } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod/v4';
import { createServerHarness } from '../../test/server-harness.js';
import {
  CREATE_PROJECT_UI_URI,
  getAppResources,
} from '../resources/app-resources.js';
import { createSkillsProvider, SKILLS_TTL_MS } from './provider.js';
import { buildTarball, createIndexFetch } from './test-helpers.js';

const SKILL_MD =
  '---\nname: alpha\ndescription: The alpha skill.\nlicense: MIT\nmetadata:\n  author: supabase\n---\n\nHello';
const SKILL_URI = 'skill://alpha/SKILL.md';
const FOO_URI = 'skill://alpha/references/foo.md';

const harness = createServerHarness();

beforeEach(() => harness.reset());
afterEach(() => harness.close());

async function skillsOptions() {
  const tarball = await buildTarball({
    'SKILL.md': SKILL_MD,
    'references/foo.md': '# Foo',
  });
  return { fetchImpl: createIndexFetch([{ name: 'alpha', tarball }]) };
}

/** Raw wire result, without the SDK's era-specific result schemas. */
function rawRequest(client: Client, method: string, params = {}) {
  return client.request({ method, params }, z.looseObject({}));
}

describe.each([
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
    cacheFields: { ttlMs: SKILLS_TTL_MS, cacheScope: 'public' },
  },
])('skills over MCP ($era)', ({ era, connect, cacheFields }) => {
  it('serves list, get and digest-verified reads', async () => {
    const client = await connect();
    expect(client.getNegotiatedProtocolVersion()).toBe(era);
    const skills = new SkillsClient(client);
    expect(skills.supported).toBe(true);
    expect(client.getServerCapabilities()?.resources).toBeDefined();

    const rawList = await rawRequest(client, SKILLS_LIST_METHOD);
    const rawGet = await rawRequest(client, SKILLS_GET_METHOD, {
      uri: SKILL_URI,
    });
    const { _meta, skills: _skills, ...listCacheFields } = rawList;
    expect(listCacheFields).toEqual(cacheFields);
    expect(rawGet).toMatchObject(cacheFields);

    const listed = await skills.list();
    expect(listed.skills).toHaveLength(1);
    expect(listed.skills[0]).toMatchObject({
      uri: SKILL_URI,
      frontmatter: {
        name: 'alpha',
        description: 'The alpha skill.',
        license: 'MIT',
        metadata: { author: 'supabase' },
      },
    });

    const { skill } = await skills.get(SKILL_URI);
    expect(
      Array.isArray(skill.resources) && skill.resources.map((r) => r.uri)
    ).toEqual([SKILL_URI, FOO_URI]);

    expect(await skills.read(skill)).toMatchObject({
      uri: SKILL_URI,
      verified: true,
      text: SKILL_MD,
    });
    expect(await skills.read(skill, 'references/foo.md')).toMatchObject({
      uri: FOO_URI,
      verified: true,
      text: '# Foo',
    });

    await expect(skills.get('skill://missing/SKILL.md')).rejects.toMatchObject({
      code: ProtocolErrorCode.InvalidParams,
    });
  });
});

describe('skills over MCP (2026-07-28)', () => {
  it('rejects unknown skill files with InvalidParams', async () => {
    const { client } = await harness.setupModern({
      skills: await skillsOptions(),
    });

    await expect(
      client.readResource({ uri: 'skill://alpha/references/missing.md' })
    ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });
  });

  it('sends cacheScope, and ttlMs 0 while stale', async () => {
    const provider = createSkillsProvider(await skillsOptions());
    const { client } = await harness.setupModern({
      skills: {
        cacheScope: 'private',
        provider: {
          getManifest: async () => ({
            ...(await provider.getManifest()),
            stale: true,
          }),
        },
      },
    });

    expect(await rawRequest(client, SKILLS_LIST_METHOD)).toMatchObject({
      ttlMs: 0,
      cacheScope: 'private',
    });
  });

  it('keeps serving MCP Apps resources when skills discovery fails', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      skills: {
        fetchImpl: async () => new Response('unavailable', { status: 503 }),
      },
      clientCapabilities: {
        extensions: {
          [APPS_EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] },
        },
      },
    });

    expect(
      Object.keys(client.getServerCapabilities()?.extensions ?? {}).sort()
    ).toEqual([APPS_EXTENSION_ID, SKILLS_EXTENSION_ID].sort());
    await expect(rawRequest(client, SKILLS_LIST_METHOD)).rejects.toMatchObject({
      code: ProtocolErrorCode.InternalError,
    });

    expect(
      (await client.listResources()).resources.map((r) => r.uri).sort()
    ).toEqual(
      getAppResources()
        .map((view) => view.uri)
        .sort()
    );
    expect(
      (await client.readResource({ uri: CREATE_PROJECT_UI_URI })).contents
    ).toHaveLength(1);
  });
});
