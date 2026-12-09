import {
  isInputRequiredResult,
  type Client,
} from '@modelcontextprotocol/client';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  API_URL,
  createOrganization,
  createProject,
  createProjectFixture,
} from '../test/mocks.js';
import { callModernTool, createServerHarness } from '../test/server-harness.js';
import { TELEMETRY_META_KEY, VIEW_INSTANCE_ID_META_KEY } from './apps/index.js';
import { APPS_CLIENT_CAPABILITIES, VIEW_URIS } from '../test/apps-fixtures.js';

const harness = createServerHarness();

beforeEach(() => harness.reset());
afterEach(() => harness.close());

describe('MCP Apps telemetry config', () => {
  const TELEMETRY = {
    posthogHost: 'https://eu.i.posthog.com/',
    posthogKey: ' phc_public_key\n',
  };
  const NORMALISED = {
    posthogHost: 'https://eu.i.posthog.com',
    posthogKey: 'phc_public_key',
  };

  async function viewConnectDomains(client: Client) {
    const { resources } = await client.listResources();
    const domains = new Set<string>();
    for (const uri of VIEW_URIS) {
      const listed = resources.find((r) => r.uri === uri)?._meta as
        | { ui: { csp: { connectDomains: string[] } } }
        | undefined;
      const { contents } = await client.readResource({ uri });
      const read = contents[0]?._meta as typeof listed;
      expect(read?.ui.csp, uri).toEqual(listed?.ui.csp);
      domains.add(JSON.stringify(listed?.ui.csp.connectDomains));
    }
    expect(domains.size).toBe(1);
    return JSON.parse([...domains][0]!) as string[];
  }

  async function createFreeProject(client: Client) {
    const org = await createOrganization({
      name: 'Free Org',
      plan: 'free',
      allowed_release_channels: ['ga'],
    });
    const result = await callModernTool(client, {
      name: 'create_project',
      arguments: {
        name: 'New Project',
        region: 'us-east-1',
        organization_id: org.id,
      },
    });
    if (isInputRequiredResult(result)) throw new Error('expected a result');
    return result;
  }

  test('without the option: no telemetry meta and no connect domains', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      clientCapabilities: {
        ...APPS_CLIENT_CAPABILITIES,
        elicitation: { form: {} },
      },
    });

    expect(await viewConnectDomains(client)).toEqual([]);
    const result = await createFreeProject(client);
    expect(result._meta?.[VIEW_INSTANCE_ID_META_KEY]).toEqual(
      expect.any(String)
    );
    expect(result._meta).not.toHaveProperty([TELEMETRY_META_KEY]);
  });

  test('with the option: render results carry the config and the CSP allows its origin', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      appsTelemetry: TELEMETRY,
      clientCapabilities: {
        ...APPS_CLIENT_CAPABILITIES,
        elicitation: { form: {} },
      },
    });

    expect(await viewConnectDomains(client)).toEqual([NORMALISED.posthogHost]);
    const result = await createFreeProject(client);
    expect(result._meta?.[VIEW_INSTANCE_ID_META_KEY]).toEqual(
      expect.any(String)
    );
    expect(result._meta?.[TELEMETRY_META_KEY]).toStrictEqual(NORMALISED);
  });

  test.each([
    ['an http host', { ...TELEMETRY, posthogHost: 'http://eu.i.posthog.com' }],
    ['a garbage host', { ...TELEMETRY, posthogHost: 'not a url' }],
    ['an empty key', { ...TELEMETRY, posthogKey: '' }],
    ['a personal API key', { ...TELEMETRY, posthogKey: 'phx_personal' }],
    ['a key with no known prefix', { ...TELEMETRY, posthogKey: 'k' }],
    ['a bare project key prefix', { ...TELEMETRY, posthogKey: 'phc_' }],
    [
      'a host with a path',
      { ...TELEMETRY, posthogHost: 'https://eu.i.posthog.com/ingest/' },
    ],
    [
      'a host with credentials',
      { ...TELEMETRY, posthogHost: 'https://user:pass@eu.i.posthog.com' },
    ],
  ])('with %s: behaves as disabled', async (_, appsTelemetry) => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      appsTelemetry,
      clientCapabilities: {
        ...APPS_CLIENT_CAPABILITIES,
        elicitation: { form: {} },
      },
    });

    expect(await viewConnectDomains(client)).toEqual([]);
    const result = await createFreeProject(client);
    expect(result._meta).not.toHaveProperty([TELEMETRY_META_KEY]);
  });

  test('not on input-required results', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      appsTelemetry: TELEMETRY,
      clientCapabilities: {
        ...APPS_CLIENT_CAPABILITIES,
        elicitation: { form: {} },
      },
    });
    const org = await createOrganization({
      name: 'Paid Org',
      plan: 'pro',
      allowed_release_channels: ['ga'],
    });
    await createProject({
      name: 'Existing Project',
      region: 'us-east-1',
      organization_id: org.id,
    });

    const result = await callModernTool(client, {
      name: 'create_project',
      arguments: {
        name: 'Paid Project',
        region: 'us-east-1',
        organization_id: org.id,
      },
    });

    expect(isInputRequiredResult(result)).toBe(true);
    expect(result._meta ?? {}).not.toHaveProperty([TELEMETRY_META_KEY]);
  });

  test('not on error results', async () => {
    harness.mockServer?.use(
      http.get(`${API_URL}/v1/projects/:projectId/advisors/:category`, () =>
        HttpResponse.json({ message: 'Bad Gateway' }, { status: 502 })
      ),
      http.post(`${API_URL}/v2/projects/:projectId/advisors/run`, () =>
        HttpResponse.json({ message: 'Bad Gateway' }, { status: 502 })
      )
    );
    const { project } = await createProjectFixture();
    const { client } = await harness.setupModern({
      experimentalApps: true,
      appsTelemetry: TELEMETRY,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    const result = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
    });
    if (isInputRequiredResult(result)) throw new Error('expected a result');

    expect(result.isError).toBe(true);
    expect(result._meta ?? {}).not.toHaveProperty([TELEMETRY_META_KEY]);
  });

  test.each([
    ['flag off', false, APPS_CLIENT_CAPABILITIES],
    ['client without the extension', true, {}],
  ])('%s: never sent', async (_, experimentalApps, capabilities) => {
    const { client } = await harness.setupModern({
      experimentalApps,
      appsTelemetry: TELEMETRY,
      clientCapabilities: { ...capabilities, elicitation: { form: {} } },
    });

    const result = await createFreeProject(client);
    expect(result._meta ?? {}).not.toHaveProperty([TELEMETRY_META_KEY]);
    expect(result._meta ?? {}).not.toHaveProperty([VIEW_INSTANCE_ID_META_KEY]);
  });
});
