import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  API_URL,
  createOrganization,
  createProject,
  createProjectFixture,
} from '../test/mocks.js';
import { createServerHarness } from '../test/server-harness.js';

const harness = createServerHarness();
const setup = harness.setup;

beforeEach(() => harness.reset());
afterEach(() => harness.close());

describe('tools', () => {
  test('get project url', async () => {
    const { callTool } = await setup();

    const org = await createOrganization({
      name: 'My Org',
      plan: 'free',
      allowed_release_channels: ['ga'],
    });

    const project = await createProject({
      name: 'Project 1',
      region: 'us-east-1',
      organization_id: org.id,
    });
    project.status = 'ACTIVE_HEALTHY';

    const result = await callTool({
      name: 'get_project_url',
      arguments: {
        project_id: project.id,
      },
    });
    expect(result).toEqual({ url: `https://${project.id}.supabase.co` });
  });

  test('get anon or publishable keys', async () => {
    const { callTool } = await setup();
    const org = await createOrganization({
      name: 'My Org',
      plan: 'free',
      allowed_release_channels: ['ga'],
    });
    const project = await createProject({
      name: 'Project 1',
      region: 'us-east-1',
      organization_id: org.id,
    });
    project.status = 'ACTIVE_HEALTHY';

    const result = await callTool({
      name: 'get_publishable_keys',
      arguments: {
        project_id: project.id,
      },
    });

    expect(result.keys).toBeInstanceOf(Array);
    expect(result.keys.length).toBe(2);

    // Check legacy anon key
    const anonKey = result.keys.find((key: any) => key.name === 'anon');
    expect(anonKey).toBeDefined();
    expect(anonKey.api_key).toEqual('dummy-anon-key');
    expect(anonKey.type).toEqual('legacy');
    expect(anonKey.id).toEqual('anon-key-id');
    expect(anonKey.disabled).toBe(true);

    // Check publishable key
    const publishableKey = result.keys.find(
      (key: any) => key.type === 'publishable'
    );
    expect(publishableKey).toBeDefined();
    expect(publishableKey.api_key).toEqual('sb_publishable_dummy_key_1');
    expect(publishableKey.type).toEqual('publishable');
    expect(publishableKey.description).toEqual('Main publishable key');
  });
});

describe('get_publishable_keys', () => {
  test('excludes secret keys named anon', async () => {
    const { project } = await createProjectFixture();
    const { callTool } = await setup();

    harness.mockServer?.use(
      http.get(`${API_URL}/v1/projects/:projectId/api-keys`, () =>
        HttpResponse.json([
          { name: 'anon', type: 'secret', api_key: null, id: 'secret-anon' },
          { name: 'default', type: 'publishable', api_key: 'sb_publishable_1' },
        ])
      )
    );

    const result = await callTool({
      name: 'get_publishable_keys',
      arguments: { project_id: project.id },
    });

    expect(result.keys).toEqual([
      {
        api_key: 'sb_publishable_1',
        name: 'default',
        type: 'publishable',
        disabled: false,
      },
    ]);
  });

  test('throws when only a secret key named anon exists', async () => {
    const { project } = await createProjectFixture();
    const { callTool } = await setup();

    harness.mockServer?.use(
      http.get(`${API_URL}/v1/projects/:projectId/api-keys`, () =>
        HttpResponse.json([{ name: 'anon', type: 'secret', api_key: null }])
      )
    );

    await expect(
      callTool({
        name: 'get_publishable_keys',
        arguments: { project_id: project.id },
      })
    ).rejects.toThrow('No client-safe API keys (anon or publishable) found');
  });

  test('marks untyped legacy anon keys as disabled when legacy keys are disabled', async () => {
    const { project } = await createProjectFixture();
    const { callTool } = await setup();

    harness.mockServer?.use(
      http.get(`${API_URL}/v1/projects/:projectId/api-keys`, () =>
        HttpResponse.json([
          { name: 'anon', type: null, api_key: 'legacy-null' },
          { name: 'anon', api_key: 'legacy-omitted' },
        ])
      ),
      http.get(`${API_URL}/v1/projects/:projectId/api-keys/legacy`, () =>
        HttpResponse.json({ enabled: false })
      )
    );

    const result = await callTool({
      name: 'get_publishable_keys',
      arguments: { project_id: project.id },
    });

    expect(result.keys).toEqual([
      { api_key: 'legacy-null', name: 'anon', type: 'legacy', disabled: true },
      {
        api_key: 'legacy-omitted',
        name: 'anon',
        type: 'legacy',
        disabled: true,
      },
    ]);
  });
});

describe('generate_typescript_types', () => {
  test('omits included_schemas when schemas is not given', async () => {
    const { project } = await createProjectFixture();
    const { callTool } = await setup();

    const result = await callTool({
      name: 'generate_typescript_types',
      arguments: { project_id: project.id },
    });

    expect(result.types).toContain('// included_schemas: (not sent)');
  });

  test('passes schemas through as included_schemas', async () => {
    const { project } = await createProjectFixture();
    const { callTool } = await setup();

    const result = await callTool({
      name: 'generate_typescript_types',
      arguments: { project_id: project.id, schemas: ['public', 'mcp_types'] },
    });

    expect(result.types).toContain('// included_schemas: public,mcp_types');
  });

  test('rejects an empty schemas list', async () => {
    const { project } = await createProjectFixture();
    const { callTool } = await setup();

    const result = callTool({
      name: 'generate_typescript_types',
      arguments: { project_id: project.id, schemas: [] },
    });

    await expect(result).rejects.toThrow(
      'Too small: expected array to have >=1 items'
    );
  });

  test('advertises schemas as an optional array of schema names', async () => {
    const { client } = await setup();

    const { tools } = await client.listTools();
    const tool = tools.find(
      (tool) => tool.name === 'generate_typescript_types'
    );

    expect(tool?.inputSchema.properties?.schemas).toMatchObject({
      type: 'array',
      minItems: 1,
      items: { type: 'string', minLength: 1 },
    });
    expect(tool?.inputSchema.required ?? []).not.toContain('schemas');
  });
});
