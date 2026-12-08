import {
  EXTENSION_ID,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import {
  type CallToolResult,
  isInputRequiredResult,
  type Client,
} from '@modelcontextprotocol/client';
import {
  CLIENT_CAPABILITIES_META_KEY,
  createMcpHandler,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  ACCESS_TOKEN,
  API_URL,
  createOrganization,
  createProject,
  createProjectFixture,
} from '../test/mocks.js';
import { callModernTool, createServerHarness } from '../test/server-harness.js';
import {
  DASHBOARD_URL_META_KEY,
  TELEMETRY_META_KEY,
  VIEW_DATA_META_KEY,
  VIEW_INSTANCE_ID_META_KEY,
} from './apps/index.js';
import type {
  Issue,
  IssuesPage,
  ShowIssuesViewData,
} from './apps/show-issues.js';
import type { IssuesResult } from './issues.js';
import { createSupabaseApiPlatform } from './platform/api-platform.js';
import type { SupabasePlatform } from './platform/types.js';
import {
  CREATE_BRANCH_UI_URI,
  CREATE_PROJECT_UI_URI,
  getAppResources,
  SHOW_ISSUES_UI_URI,
  viewMeta,
  withDisplayModes,
} from './resources/app-resources.js';
import { createSupabaseMcpServer } from './server.js';

const harness = createServerHarness();

beforeEach(() => harness.reset());
afterEach(() => harness.close());

const VIEW_URIS = getAppResources().map((view) => view.uri);

const APPS_CLIENT_CAPABILITIES = {
  extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } },
};

async function linkedViewUris(client: Client) {
  const { tools } = await client.listTools();
  return tools
    .flatMap((tool) => {
      const ui = tool._meta?.ui as { resourceUri?: string } | undefined;
      return ui?.resourceUri ? [ui.resourceUri] : [];
    })
    .sort();
}

async function expectNoUiToolMeta(client: Client) {
  const { tools } = await client.listTools();
  expect(tools.filter((tool) => tool._meta?.ui !== undefined)).toEqual([]);
}

async function listedViewUris(client: Client) {
  const { resources } = await client.listResources();
  return resources
    .map((r) => r.uri)
    .filter((uri) => uri.startsWith('ui://'))
    .sort();
}

async function sendLegacyHttp(
  handler: { fetch(request: Request): Promise<Response> },
  method: string,
  params: Record<string, unknown> = {}
) {
  const response = await handler.fetch(
    new Request('https://mcp.test', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            [CLIENT_CAPABILITIES_META_KEY]: APPS_CLIENT_CAPABILITIES,
          },
        },
      }),
    })
  );
  const body = await response.text();
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const dataLine = body.split('\n').find((line) => line.startsWith('data: '));
    if (!dataLine) throw new Error(`Expected SSE data line in: ${body}`);
    return JSON.parse(dataLine.slice('data: '.length));
  }
  return JSON.parse(body);
}

async function expectViewsUnreadable(client: Client) {
  for (const uri of VIEW_URIS) {
    await expect(client.readResource({ uri }), uri).rejects.toThrow();
  }
}

describe('MCP Apps', () => {
  test('flag off omits views from list but serves them to capable clients', async () => {
    const { client } = await harness.setupModern({
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    await expectNoUiToolMeta(client);
    expect(await listedViewUris(client)).toEqual([]);
    expect(client.getServerCapabilities()?.resources).toEqual({});
    expect(client.getServerCapabilities()?.extensions).toBeUndefined();

    for (const uri of VIEW_URIS) {
      const { contents } = await client.readResource({ uri });
      const [content] = contents;
      const html = content && 'text' in content ? content.text : '';
      expect(html, uri).toMatch(/^<!doctype html>/i);
    }
  });

  test('flag off preserves dashboard URL metadata for capable clients', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: false,
      dashboardUrl: 'https://supabase.green/dashboard/',
      clientCapabilities: {
        ...APPS_CLIENT_CAPABILITIES,
        elicitation: { form: {} },
      },
    });
    const org = await createOrganization({
      name: 'Free Org',
      plan: 'free',
      allowed_release_channels: ['ga'],
    });

    await expectNoUiToolMeta(client);

    const result = await callModernTool(client, {
      name: 'create_project',
      arguments: {
        name: 'Drain Project',
        region: 'us-east-1',
        organization_id: org.id,
      },
    });
    if (isInputRequiredResult(result)) throw new Error('expected a result');

    expect(result._meta?.[DASHBOARD_URL_META_KEY]).toBe(
      'https://supabase.green/dashboard'
    );
  });

  test('flag off hides views and dashboard URL from incapable clients', async () => {
    const incapable = await harness.setupModern({
      experimentalApps: false,
      dashboardUrl: 'https://supabase.green/dashboard/',
      clientCapabilities: { elicitation: { form: {} } },
    });
    await expectNoUiToolMeta(incapable.client);
    expect(await listedViewUris(incapable.client)).toEqual([]);
    await expectViewsUnreadable(incapable.client);

    const org = await createOrganization({
      name: 'Free Org',
      plan: 'free',
      allowed_release_channels: ['ga'],
    });
    const result = await callModernTool(incapable.client, {
      name: 'create_project',
      arguments: {
        name: 'Plain Project',
        region: 'us-east-1',
        organization_id: org.id,
      },
    });
    if (isInputRequiredResult(result)) throw new Error('expected a result');
    expect(result._meta?.[DASHBOARD_URL_META_KEY]).toBeUndefined();
  });

  test.each([false, true])(
    'legacy HTTP ignores forwarded Apps metadata when flag is %s',
    async (experimentalApps) => {
      const { project } = await createProjectFixture();
      const org = await createOrganization({
        name: 'Legacy Org',
        plan: 'free',
        allowed_release_channels: ['ga'],
      });
      const platform = createSupabaseApiPlatform({
        accessToken: ACCESS_TOKEN,
        apiUrl: API_URL,
      });
      const handler = createMcpHandler(
        () =>
          createSupabaseMcpServer({
            platform,
            experimentalApps,
            dashboardUrl: 'https://supabase.green/dashboard/',
          }),
        { legacy: 'stateless' }
      );

      try {
        const toolsRes = await sendLegacyHttp(handler, 'tools/list');
        const tools = toolsRes.result.tools as {
          name: string;
          _meta?: { ui?: unknown };
        }[];
        expect(tools.filter((tool) => tool._meta?.ui !== undefined)).toEqual(
          []
        );
        const names = tools.map((tool) => tool.name);
        expect(names).not.toContain('show_issues');
        expect(names).not.toContain('app_paginate_issues');
        expect(names).not.toContain('app_get_issue');

        const resourcesRes = await sendLegacyHttp(handler, 'resources/list');
        if (experimentalApps) {
          expect(resourcesRes.result.resources).toEqual([]);
        } else {
          expect(resourcesRes.error).toBeDefined();
        }

        for (const uri of VIEW_URIS) {
          const readRes = await sendLegacyHttp(handler, 'resources/read', {
            uri,
          });
          if (experimentalApps) {
            expect(readRes.result?.isError, uri).toBe(true);
          } else {
            expect(readRes.error, uri).toBeDefined();
          }
        }

        for (const name of [
          'show_issues',
          'app_paginate_issues',
          'app_get_issue',
        ]) {
          const callRes = await sendLegacyHttp(handler, 'tools/call', {
            name,
            arguments: { project_id: project.id },
          });
          expect(callRes.result?.isError, name).toBe(true);
          expect(callRes.result?.content?.[0]?.text, name).toContain(
            'tool not found'
          );
        }

        const createRes = await sendLegacyHttp(handler, 'tools/call', {
          name: 'create_project',
          arguments: {
            name: 'Legacy Project',
            region: 'us-east-1',
            organization_id: org.id,
          },
        });
        expect(
          createRes.result?._meta?.[DASHBOARD_URL_META_KEY]
        ).toBeUndefined();
      } finally {
        await handler.close();
      }
    }
  );

  test.each([false, true])(
    'legacy stream ignores forged Apps envelope when flag is %s',
    async (experimentalApps) => {
      const { project } = await createProjectFixture();
      const { client } = await harness.setup({
        experimentalApps,
        clientCapabilities: APPS_CLIENT_CAPABILITIES,
      });
      const forgedMeta = {
        [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
        [CLIENT_CAPABILITIES_META_KEY]: APPS_CLIENT_CAPABILITIES,
      };

      const toolsRes = (await client.request({
        method: 'tools/list',
        params: { _meta: forgedMeta },
      })) as { tools: { name: string; _meta?: { ui?: unknown } }[] };
      expect(
        toolsRes.tools.filter((tool) => tool._meta?.ui !== undefined)
      ).toEqual([]);
      const names = toolsRes.tools.map((tool) => tool.name);
      expect(names).not.toContain('show_issues');
      expect(names).not.toContain('app_paginate_issues');
      expect(names).not.toContain('app_get_issue');

      if (experimentalApps) {
        const resourcesRes = (await client.request({
          method: 'resources/list',
          params: { _meta: forgedMeta },
        })) as { resources: unknown[] };
        expect(resourcesRes.resources).toEqual([]);
      } else {
        expect(client.getServerCapabilities()).toEqual({ tools: {} });
        await expect(
          client.request({
            method: 'resources/list',
            params: { _meta: forgedMeta },
          })
        ).rejects.toThrow();
      }

      for (const uri of VIEW_URIS) {
        await expect(
          client.request({
            method: 'resources/read',
            params: { uri, _meta: forgedMeta },
          }),
          uri
        ).rejects.toThrow();
      }

      for (const name of [
        'show_issues',
        'app_paginate_issues',
        'app_get_issue',
      ]) {
        const callRes = (await client.request({
          method: 'tools/call',
          params: {
            name,
            arguments: { project_id: project.id },
            _meta: forgedMeta,
          },
        })) as CallToolResult;
        expect(callRes.isError, name).toBe(true);
        const [content] = callRes.content;
        expect(content?.type === 'text' ? content.text : '', name).toContain(
          'tool not found'
        );
      }
    }
  );

  test('flag on, client without the extension: no links or views', async () => {
    const { client } = await harness.setupModern({ experimentalApps: true });

    expect(await linkedViewUris(client)).toEqual([]);
    expect(await listedViewUris(client)).toEqual([]);
    await expectViewsUnreadable(client);
    // Capabilities are fixed before any request, so they follow the flag alone.
    expect(client.getServerCapabilities()?.extensions).toEqual({
      [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] },
    });
  });

  test('flag on, legacy client: no links or views', async () => {
    const { client } = await harness.setup({
      experimentalApps: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    expect(await linkedViewUris(client)).toEqual([]);
    expect(await listedViewUris(client)).toEqual([]);
    await expectViewsUnreadable(client);
  });

  test('flag on, client with the extension: tools link to listed views', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    const { tools } = await client.listTools();
    const linkOf = (name: string) =>
      (
        tools.find((tool) => tool.name === name)?._meta?.ui as
          | { resourceUri?: string }
          | undefined
      )?.resourceUri;
    expect(linkOf('create_project')).toBe(CREATE_PROJECT_UI_URI);
    expect(linkOf('create_branch')).toBe(CREATE_BRANCH_UI_URI);
    expect(linkOf('show_issues')).toBe(SHOW_ISSUES_UI_URI);

    expect(await listedViewUris(client)).toEqual([...VIEW_URIS].sort());
    expect(await linkedViewUris(client)).toEqual([...VIEW_URIS].sort());
  });

  test("a disabled feature group's views are neither listed nor readable", async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
      features: ['debugging'],
    });

    expect(await listedViewUris(client)).toEqual([SHOW_ISSUES_UI_URI]);
    expect(await linkedViewUris(client)).toEqual([SHOW_ISSUES_UI_URI]);
    const { contents } = await client.readResource({ uri: SHOW_ISSUES_UI_URI });
    expect(contents[0]?.uri).toBe(SHOW_ISSUES_UI_URI);
    for (const uri of [CREATE_PROJECT_UI_URI, CREATE_BRANCH_UI_URI]) {
      await expect(client.readResource({ uri }), uri).rejects.toThrow();
    }
  });

  test('views set CSP, border and display mode metadata in the listing and content', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    const expectedMeta = {
      ui: {
        csp: { connectDomains: [], resourceDomains: [] },
        prefersBorder: false,
        permissions: { clipboardWrite: {} },
      },
      'openai/ui': {
        availableDisplayModes: ['inline'],
      },
    };

    const { resources } = await client.listResources();
    for (const uri of VIEW_URIS) {
      const resource = resources.find((r) => r.uri === uri);
      expect(resource?._meta, uri).toEqual(expectedMeta);
      expect(resource?.description, uri).toBeTruthy();

      const { contents } = await client.readResource({ uri });
      expect(contents[0]?._meta, uri).toEqual(expectedMeta);
    }
  });

  test('views are self-contained HTML', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    for (const uri of VIEW_URIS) {
      const { contents } = await client.readResource({ uri });
      const [content] = contents;
      const html = content && 'text' in content ? content.text : '';
      expect(html, uri).toMatch(/^<!doctype html>/i);
      // Built by vite-plugin-singlefile: scripts are inlined, not loaded.
      expect(html, uri).toContain('<script type="module"');
      expect(html, uri).not.toMatch(/<script[^>]*\ssrc=/);
    }
  });

  test('view tool results carry the configured dashboard URL', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      dashboardUrl: 'https://supabase.green/dashboard/',
      clientCapabilities: {
        ...APPS_CLIENT_CAPABILITIES,
        elicitation: { form: {} },
      },
    });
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

    expect(result._meta?.[DASHBOARD_URL_META_KEY]).toBe(
      'https://supabase.green/dashboard'
    );
    expect(result.content).toEqual([
      { type: 'text', text: expect.stringContaining('"name":"New Project"') },
    ]);
  });

  test('a cost form still reaches the client unchanged', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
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
  });
});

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

describe('OpenAI plugin extensions', () => {
  test('stays off when experimentalApps is false', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: false,
      openaiPluginExtensions: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    expect(await linkedViewUris(client)).toEqual([]);
    expect(await listedViewUris(client)).toEqual([]);
    expect(client.getServerCapabilities()?.extensions).toBeUndefined();
  });

  test('flag on leaves base views unchanged for capable clients', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      openaiPluginExtensions: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    expect(await listedViewUris(client)).toEqual([...VIEW_URIS].sort());
    expect(await linkedViewUris(client)).toEqual([...VIEW_URIS].sort());
  });

  test.each([
    {
      name: 'flag off: the issues view is inline only',
      openaiPluginExtensions: false,
      preference: {},
      availableDisplayModes: ['inline'],
      declared: 'inline',
    },
    {
      name: 'flag on: the issues view prefers fullscreen and keeps inline',
      openaiPluginExtensions: true,
      preference: { preferredDisplayMode: 'fullscreen' },
      availableDisplayModes: ['fullscreen', 'inline'],
      declared: 'fullscreen inline',
    },
  ])(
    '$name',
    async ({
      openaiPluginExtensions,
      preference,
      availableDisplayModes,
      declared,
    }) => {
      const { client } = await harness.setupModern({
        experimentalApps: true,
        openaiPluginExtensions,
        clientCapabilities: APPS_CLIENT_CAPABILITIES,
      });

      const expectedMeta = {
        ui: {
          csp: { connectDomains: [], resourceDomains: [] },
          prefersBorder: false,
          permissions: { clipboardWrite: {} },
          ...preference,
        },
        'openai/ui': { availableDisplayModes },
      };

      const { resources } = await client.listResources();
      const listed = resources.find((r) => r.uri === SHOW_ISSUES_UI_URI);
      expect(listed?._meta).toEqual(expectedMeta);

      const { contents } = await client.readResource({
        uri: SHOW_ISSUES_UI_URI,
      });
      const [content] = contents;
      expect(content?._meta).toEqual(expectedMeta);
      const html = content && 'text' in content ? content.text : '';
      const markers = [
        ...html.matchAll(
          /<meta name="supabase-display-modes" content="([^"]*)"/g
        ),
      ].map(([, modes]) => modes);
      expect(markers).toEqual([declared]);
    }
  );

  test('flag on leaves the other views inline only', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: true,
      openaiPluginExtensions: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    for (const uri of [CREATE_PROJECT_UI_URI, CREATE_BRANCH_UI_URI]) {
      const { contents } = await client.readResource({ uri });
      const [content] = contents;
      expect(content?._meta?.['openai/ui'], uri).toEqual({
        availableDisplayModes: ['inline'],
      });
      expect(content?._meta?.ui, uri).not.toHaveProperty(
        'preferredDisplayMode'
      );
      const html = content && 'text' in content ? content.text : '';
      expect(html, uri).not.toContain(
        'name="supabase-display-modes" content="fullscreen'
      );
    }
  });

  describe('withDisplayModes and viewMeta', () => {
    const MARKER = (modes: string) =>
      `<meta name="supabase-display-modes" content="${modes}" /><p>view</p>`;

    test.each([
      {
        name: 'an inline-only view leaves the HTML and metadata as they were',
        displayModes: ['inline'],
        allowedDisplayModes: ['inline'],
        served: ['inline'],
        marker: 'inline',
        preference: {},
      },
      {
        name: 'a view that lists fullscreen first prefers it when allowed',
        displayModes: ['fullscreen', 'inline'],
        allowedDisplayModes: ['fullscreen', 'inline'],
        served: ['fullscreen', 'inline'],
        marker: 'fullscreen inline',
        preference: { preferredDisplayMode: 'fullscreen' },
      },
      {
        name: 'a view with fullscreen stays inline when only inline is allowed',
        displayModes: ['fullscreen', 'inline'],
        allowedDisplayModes: ['inline'],
        served: ['inline'],
        marker: 'inline',
        preference: {},
      },
      {
        name: 'an inline-only view stays inline when fullscreen is allowed',
        displayModes: ['inline'],
        allowedDisplayModes: ['fullscreen', 'inline'],
        served: ['inline'],
        marker: 'inline',
        preference: {},
      },
      {
        name: "the view's order of preference wins over the allowed order",
        displayModes: ['inline', 'fullscreen'],
        allowedDisplayModes: ['fullscreen', 'inline'],
        served: ['inline', 'fullscreen'],
        marker: 'inline fullscreen',
        preference: {},
      },
      {
        name: 'a view with no allowed mode falls back to inline',
        displayModes: ['fullscreen'],
        allowedDisplayModes: ['pip'],
        served: ['inline'],
        marker: 'inline',
        preference: {},
      },
    ] as const)(
      '$name',
      ({ displayModes, allowedDisplayModes, served, marker, preference }) => {
        const result = withDisplayModes({
          html: MARKER('inline'),
          displayModes: [...displayModes],
          allowedDisplayModes: [...allowedDisplayModes],
        });
        expect(result).toEqual({
          html: MARKER(marker),
          displayModes: served,
        });
        expect(viewMeta({ displayModes: result.displayModes })).toEqual({
          ui: {
            csp: { connectDomains: [], resourceDomains: [] },
            prefersBorder: false,
            permissions: { clipboardWrite: {} },
            ...preference,
          },
          'openai/ui': { availableDisplayModes: served },
        });
      }
    );

    test('a view without the marker falls back to inline in both', () => {
      const html = '<!doctype html><title>x</title>';
      const served = withDisplayModes({
        html,
        displayModes: ['fullscreen', 'inline'],
        allowedDisplayModes: ['fullscreen', 'inline'],
      });
      expect(served).toEqual({ html, displayModes: ['inline'] });
      const meta = viewMeta({ displayModes: served.displayModes });
      expect(meta.ui).not.toHaveProperty('preferredDisplayMode');
      expect(meta['openai/ui']).toEqual({ availableDisplayModes: ['inline'] });
    });
  });

  test('flag on grants nothing without the MCP Apps capability', async () => {
    const incapable = await harness.setupModern({
      experimentalApps: true,
      openaiPluginExtensions: true,
    });
    expect(await linkedViewUris(incapable.client)).toEqual([]);
    expect(await listedViewUris(incapable.client)).toEqual([]);
    await expectViewsUnreadable(incapable.client);

    const legacy = await harness.setup({
      experimentalApps: true,
      openaiPluginExtensions: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });
    expect(await linkedViewUris(legacy.client)).toEqual([]);
    expect(await listedViewUris(legacy.client)).toEqual([]);
    await expectViewsUnreadable(legacy.client);
  });
});

describe('issues view tools', () => {
  async function setupApps(
    options: Parameters<typeof harness.setupModern>[0] = {}
  ) {
    return harness.setupModern({
      experimentalApps: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
      ...options,
    });
  }

  /** Serves `lints` for one category and none for the others. */
  function mockLints(
    category: 'security' | 'performance',
    lints: { name: string; level: 'INFO' | 'WARN' | 'ERROR' }[]
  ) {
    harness.mockServer?.use(
      http.get(`${API_URL}/v1/projects/:projectId/advisors/${category}`, () =>
        HttpResponse.json({
          lints: lints.map((lint) => ({
            ...lint,
            title: `Title ${lint.name}`,
            description: 'Description',
            detail: 'Detail',
          })),
        })
      ),
      http.post(`${API_URL}/v2/projects/:projectId/advisors/run`, () =>
        HttpResponse.json({
          data: { type: 'project_advisors', attributes: { lints: [] } },
        })
      )
    );
  }

  async function callView(
    client: Client,
    name: string,
    args: Record<string, unknown>
  ): Promise<CallToolResult> {
    const result = await callModernTool(client, { name, arguments: args });
    if (isInputRequiredResult(result)) throw new Error('expected a result');
    return result;
  }

  function textOf(result: CallToolResult) {
    const [content] = result.content;
    if (content?.type !== 'text') throw new Error('expected text content');
    return content.text;
  }

  function viewDataOf(result: CallToolResult) {
    return result._meta?.[VIEW_DATA_META_KEY] as ShowIssuesViewData;
  }

  test('flag off omits view-only tools from list but keeps them callable for capable clients', async () => {
    mockLints('security', [{ name: 'only_check', level: 'WARN' }]);
    const { project } = await createProjectFixture();
    const { client } = await setupApps({
      experimentalApps: false,
      dashboardUrl: 'https://supabase.green/dashboard/',
    });

    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    expect(names).toContain('get_issues');
    expect(names).not.toContain('show_issues');
    expect(names).not.toContain('app_paginate_issues');
    expect(names).not.toContain('app_get_issue');
    expect(tools.filter((tool) => tool._meta?.ui !== undefined)).toEqual([]);

    const showResult = await callView(client, 'show_issues', {
      project_id: project.id,
    });
    expect(showResult.isError).toBeFalsy();
    expect(textOf(showResult)).toContain('It lists 1 issue.');
    expect(viewDataOf(showResult).page.issues.map(({ id }) => id)).toEqual([
      'only_check',
    ]);
    expect(showResult._meta?.[DASHBOARD_URL_META_KEY]).toBe(
      'https://supabase.green/dashboard'
    );

    const pageResult = await callView(client, 'app_paginate_issues', {
      project_id: project.id,
    });
    expect(pageResult.isError).toBeFalsy();
    const page = JSON.parse(textOf(pageResult)) as IssuesPage;
    expect(page.issues.map(({ id }) => id)).toEqual(['only_check']);
  });

  test.each([true, false])(
    'client without extension cannot list or call view-only tools when flag is %s',
    async (experimentalApps) => {
      const { project } = await createProjectFixture();
      const { client } = await setupApps({
        experimentalApps,
        clientCapabilities: {},
      });

      const { tools } = await client.listTools();
      const names = tools.map((tool) => tool.name);
      expect(names).toContain('get_issues');
      for (const name of [
        'show_issues',
        'app_paginate_issues',
        'app_get_issue',
      ]) {
        expect(names).not.toContain(name);
        const result = await callView(client, name, { project_id: project.id });
        expect(result.isError, name).toBe(true);
        expect(textOf(result), name).toContain('tool not found');
      }
    }
  );

  test.each(['app_paginate_issues', 'app_get_issue'])(
    '%s is listed for the view only',
    async (name) => {
      const { client } = await setupApps();

      const { tools } = await client.listTools();
      const tool = tools.find((tool) => tool.name === name);
      expect(tool?._meta).toEqual({ ui: { visibility: ['app'] } });
    }
  );

  test('the issues view tools are read-only', async () => {
    const { client } = await setupApps();

    const { tools } = await client.listTools();
    const annotationsOf = (name: string) =>
      tools.find((tool) => tool.name === name)?.annotations;
    const { title: _, ...readOnly } = annotationsOf('get_issues') ?? {};
    expect(readOnly).toMatchObject({ readOnlyHint: true });
    expect(annotationsOf('show_issues')).toEqual({
      ...readOnly,
      title: 'Show project issues',
    });
    expect(annotationsOf('app_paginate_issues')).toEqual({
      ...readOnly,
      title: 'Page project issues',
    });
    expect(annotationsOf('app_get_issue')).toEqual({
      ...readOnly,
      title: 'Get project issue',
    });
  });

  test('show_issues tells the model one sentence and gives the view its data', async () => {
    mockLints('security', [
      { name: 'warning_check', level: 'WARN' },
      { name: 'critical_check', level: 'ERROR' },
      { name: 'critical_check', level: 'ERROR' },
      { name: 'info_check', level: 'INFO' },
    ]);
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const before = Date.now();
    const result = await callView(client, 'show_issues', {
      project_id: project.id,
    });

    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([
      {
        type: 'text',
        text: 'Opened the issues view for the user. It lists 2 issues. To read the issues yourself, use get_issues.',
      },
    ]);
    expect(result.structuredContent).toBeUndefined();
    expect(result._meta?.[DASHBOARD_URL_META_KEY]).toBeDefined();

    const data = viewDataOf(result);
    expect(data.page).toEqual({
      issues: [
        {
          id: 'critical_check',
          category: 'security',
          title: 'Title critical_check',
          severity: 'critical',
          affected_count: 2,
        },
        {
          id: 'warning_check',
          category: 'security',
          title: 'Title warning_check',
          severity: 'warning',
          affected_count: 1,
        },
      ],
      total: 2,
      counts: { all: 2, security: 2, performance: 0, health: 0 },
      checks: [
        { type: 'security', status: 'complete' },
        { type: 'performance', status: 'complete' },
        { type: 'health', status: 'complete' },
      ],
      next_cursor: null,
    });
    expect(data.paging).toEqual({ type: 'all', project_id: project.id });
    expect(data.opened.project).toBe(project.id);
    expect(data.opened.at).toBeGreaterThanOrEqual(before);
    expect(data.context).toEqual({
      project: { id: project.id },
      connection: { readOnly: false, scopedProjectId: null },
    });
  });

  test('show_issues pages only the requested type, counts every category and reports the connection scope', async () => {
    mockLints('performance', [{ name: 'slow', level: 'WARN' }]);
    const read: string[] = [];
    harness.mockServer?.events.on('request:start', ({ request }) => {
      const advisor = new URL(request.url).pathname.match(
        /\/advisors\/(security|performance|run)$/
      )?.[1];
      if (advisor) read.push(advisor);
    });
    const { project } = await createProjectFixture();
    const { client } = await setupApps({
      projectId: project.id,
      readOnly: true,
    });

    const result = await callView(client, 'show_issues', { type: 'security' });

    expect(textOf(result)).toBe(
      'Opened the issues view for the user. It lists 0 issues. To read the issues yourself, use get_issues.'
    );
    // Every category is read for the counts.
    expect(read.sort()).toEqual(['performance', 'run', 'security']);
    const data = viewDataOf(result);
    // A project-scoped server's paging tool takes no project_id.
    expect(data.paging).toEqual({ type: 'security', project_id: null });
    expect(data.page.total).toBe(0);
    expect(data.page.counts).toEqual({
      all: 1,
      security: 0,
      performance: 1,
      health: 0,
    });
    expect(data.page.checks).toEqual([
      { type: 'security', status: 'complete' },
    ]);
    expect(data.context.connection).toEqual({
      readOnly: true,
      scopedProjectId: project.id,
    });
  });

  test('show_issues reports one unavailable category and keeps the others', async () => {
    mockLints('security', [{ name: 'only_check', level: 'WARN' }]);
    harness.mockServer?.use(
      http.post(`${API_URL}/v2/projects/:projectId/advisors/run`, () =>
        HttpResponse.json({ message: 'Health is down' }, { status: 500 })
      )
    );
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'show_issues', {
      project_id: project.id,
    });

    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toBe(
      'Opened the issues view for the user. It lists 1 issue. Partial: the health check could not be read, so its issues are not counted. To read the issues yourself, use get_issues.'
    );
    const { page } = viewDataOf(result);
    expect(page.issues.map(({ id }) => id)).toEqual(['only_check']);
    expect(page.checks).toEqual([
      { type: 'security', status: 'complete' },
      { type: 'performance', status: 'complete' },
      { type: 'health', status: 'unavailable', reason: expect.any(String) },
    ]);
    // The failed category is null, not 0.
    expect(page.counts).toEqual({
      all: 1,
      security: 1,
      performance: 0,
      health: null,
    });
  });

  test('a page of another type still counts the failed category as null', async () => {
    mockLints('security', [{ name: 'only_check', level: 'WARN' }]);
    harness.mockServer?.use(
      http.post(`${API_URL}/v2/projects/:projectId/advisors/run`, () =>
        HttpResponse.json({ message: 'Health is down' }, { status: 500 })
      )
    );
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'show_issues', {
      project_id: project.id,
      type: 'performance',
    });

    // The performance page is complete, so it is not partial.
    expect(textOf(result)).toBe(
      'Opened the issues view for the user. It lists 0 issues. To read the issues yourself, use get_issues.'
    );
    const { page } = viewDataOf(result);
    expect(page.checks).toEqual([{ type: 'performance', status: 'complete' }]);
    expect(page.counts).toEqual({
      all: 1,
      security: 1,
      performance: 0,
      health: null,
    });
  });

  test.each(['all', 'security', 'performance', 'health'])(
    'the first page for type %s counts the whole project',
    async (type) => {
      mockLints('security', [
        { name: 'sec_a', level: 'WARN' },
        { name: 'sec_b', level: 'ERROR' },
      ]);
      mockLints('performance', [
        { name: 'perf_a', level: 'WARN' },
        { name: 'perf_info', level: 'INFO' },
      ]);
      const { project } = await createProjectFixture();
      const { client } = await setupApps();
      const counts = { all: 3, security: 2, performance: 1, health: 0 };

      const shown = viewDataOf(
        await callView(client, 'show_issues', { project_id: project.id, type })
      ).page;
      expect(shown.counts).toEqual(counts);

      // A refresh is a first page with no cursor.
      const refreshed = await callView(client, 'app_paginate_issues', {
        project_id: project.id,
        type,
      });
      expect(refreshed.isError).toBeFalsy();
      expect((JSON.parse(textOf(refreshed)) as IssuesPage).counts).toEqual(
        counts
      );
    }
  );

  test('show_issues is an error, not 0 issues, when no check can be read', async () => {
    harness.mockServer?.use(
      http.get(`${API_URL}/v1/projects/:projectId/advisors/:category`, () =>
        HttpResponse.json({ message: 'Bad Gateway' }, { status: 502 })
      ),
      http.post(`${API_URL}/v2/projects/:projectId/advisors/run`, () =>
        HttpResponse.json({ message: 'Bad Gateway' }, { status: 502 })
      )
    );
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'show_issues', {
      project_id: project.id,
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(
      "Could not read the project's issues: the security, performance and health checks are unavailable. This does not mean the project has no issues."
    );
  });

  test('show_issues scopes the view to the conversation in openai/session, out of the text', async () => {
    mockLints('security', []);
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
      _meta: { 'openai/session': 'v1/conversation-123' },
    });
    if (isInputRequiredResult(result)) throw new Error('expected a result');

    expect(viewDataOf(result).conversation_scope).toBe('v1/conversation-123');
    expect(JSON.stringify(result.content)).not.toContain('conversation-123');
  });

  test.each([
    ['no _meta', undefined],
    ['no openai/session', { 'openai/locale': 'en-US' }],
    ['an empty openai/session', { 'openai/session': '' }],
    ['a non-string openai/session', { 'openai/session': 42 }],
  ])('show_issues sends no conversation scope with %s', async (_, meta) => {
    mockLints('security', []);
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
      ...(meta && { _meta: meta }),
    });
    if (isInputRequiredResult(result)) throw new Error('expected a result');

    expect(result.isError).toBeFalsy();
    expect(viewDataOf(result)).not.toHaveProperty('conversation_scope');
  });

  test('pages from show_issues to the end with app_paginate_issues', async () => {
    const names = Array.from(
      { length: 45 },
      (_, i) => `check_${String(i).padStart(2, '0')}`
    );
    mockLints(
      'security',
      names.map((name, i) => ({ name, level: i % 3 ? 'WARN' : 'ERROR' }))
    );
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const first = viewDataOf(
      await callView(client, 'show_issues', { project_id: project.id })
    ).page;
    const pages: IssuesPage[] = [first];
    let cursor = first.next_cursor;
    while (cursor) {
      const result = await callView(client, 'app_paginate_issues', {
        project_id: project.id,
        cursor,
      });
      expect(result.isError).toBeFalsy();
      const page = JSON.parse(textOf(result)) as IssuesPage;
      pages.push(page);
      cursor = page.next_cursor;
    }

    expect(pages.map((page) => page.issues.length)).toEqual([20, 20, 5]);
    const seen = pages.flatMap((page) => page.issues.map(({ id }) => id));
    expect(new Set(seen).size).toBe(45);
    expect(pages.every((page) => page.total === 45)).toBe(true);
    // Only the first page counts; a later page leaves them out.
    const counts = { all: 45, security: 45, performance: 0, health: 0 };
    expect(first.counts).toEqual(counts);
    expect(pages.slice(1).map((page) => page.counts)).toEqual([
      undefined,
      undefined,
    ]);

    // No cursor reads the first page again, which is how the view refreshes.
    const refreshed = await callView(client, 'app_paginate_issues', {
      project_id: project.id,
      limit: 50,
    });
    const refreshedPage = JSON.parse(textOf(refreshed)) as IssuesPage;
    expect(refreshedPage.issues.map(({ id }) => id)).toEqual(seen);
    expect(refreshedPage.counts).toEqual(counts);
  });

  test.each([
    ['garbage', 'not-a-cursor'],
    [
      'made for another type',
      Buffer.from(
        JSON.stringify({
          v: 1,
          type: 'health',
          after: ['warning', 'health', 'x'],
        })
      ).toString('base64url'),
    ],
  ])('app_paginate_issues rejects a cursor that is %s', async (_, cursor) => {
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'app_paginate_issues', {
      project_id: project.id,
      cursor,
    });

    expect(result.isError).toBe(true);
    // The view starts over on the code; the message is for the model.
    expect(JSON.parse(textOf(result))).toEqual({
      error: {
        name: 'ToolCallerError',
        message: expect.stringContaining('cursor is invalid'),
        code: 'invalid_cursor',
      },
    });
  });

  test('app_paginate_issues takes every type on a platform without health advisors', async () => {
    const platform: SupabasePlatform = {
      debugging: {
        async getLogs() {
          return [];
        },
        async getSecurityAdvisors() {
          return {
            lints: [
              {
                name: 'only_check',
                title: 'Only check',
                description: 'Description',
                detail: 'Detail',
                level: 'WARN',
              },
            ],
          };
        },
        async getPerformanceAdvisors() {
          return { lints: [] };
        },
      },
    };
    const { client } = await setupApps({ platform, features: ['debugging'] });
    const { client: withHealth } = await setupApps({ features: ['debugging'] });

    const inputSchemaOf = async (client: Client, name: string) =>
      (await client.listTools()).tools.find((tool) => tool.name === name)
        ?.inputSchema;
    const schema = await inputSchemaOf(client, 'app_paginate_issues');
    expect(schema).toEqual(
      await inputSchemaOf(withHealth, 'app_paginate_issues')
    );
    expect(schema?.properties?.type).toMatchObject({
      enum: ['all', 'security', 'performance', 'health'],
    });
    // The model reads show_issues' schema, so it offers only what get_issues does.
    expect(
      (await inputSchemaOf(client, 'show_issues'))?.properties?.type
    ).toMatchObject({ enum: ['all', 'security', 'performance'] });

    async function pageOf(type: string) {
      const result = await callView(client, 'app_paginate_issues', {
        project_id: 'legacy',
        type,
      });
      expect(result.isError, type).toBeFalsy();
      return JSON.parse(textOf(result)) as IssuesPage;
    }
    const checks = [
      { type: 'security', status: 'complete' },
      { type: 'performance', status: 'complete' },
      {
        type: 'health',
        status: 'unsupported',
        reason: 'Health issues are not supported by this platform',
      },
    ];

    // Health is absent from the counts, as from show_issues' type.
    const counts = { all: 1, security: 1, performance: 0 };

    const health = await pageOf('health');
    expect(health).toMatchObject({ issues: [], total: 0, next_cursor: null });
    // A filtered page reports only its own category.
    expect(health.checks).toEqual([checks[2]]);
    expect(health.counts).toEqual(counts);

    const all = await pageOf('all');
    expect(all.issues.map(({ id }) => id)).toEqual(['only_check']);
    expect(all.checks).toEqual(checks);
    expect(all.counts).toEqual(counts);

    const shown = await callView(client, 'show_issues', {
      project_id: 'legacy',
    });
    expect(viewDataOf(shown).page.counts).toEqual(counts);
  });

  test('app_paginate_issues caps the limit at 50', async () => {
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'app_paginate_issues', {
      project_id: project.id,
      limit: 51,
    });

    expect(result.isError).toBe(true);
  });

  test('app_get_issue returns one issue in full, as get_issues does', async () => {
    mockLints('performance', [{ name: 'slow', level: 'WARN' }]);
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'app_get_issue', {
      project_id: project.id,
      id: 'slow',
    });

    expect(result.isError).toBeFalsy();
    const issue = JSON.parse(textOf(result)) as Issue;
    expect(issue).toEqual({
      id: 'slow',
      title: 'Title slow',
      description: 'Description',
      severity: 'warning',
      category: 'performance',
      source: 'lint',
      docs_url: expect.any(String),
      affected_count: 1,
      affected: [
        {
          id: expect.any(String),
          resource: { type: 'project', name: 'Project', schema: null },
          detail: 'Detail',
          severity: 'warning',
        },
      ],
    });
    const all = await callView(client, 'get_issues', {
      project_id: project.id,
    });
    const { issues } = JSON.parse(textOf(all)) as IssuesResult;
    expect(issue).toEqual(issues.find(({ id }) => id === 'slow'));
  });

  test('app_get_issue sends at most 20 affected objects, most severe first, and the true affected_count', async () => {
    const table = (i: number) => `t_${String(i).padStart(2, '0')}`;
    harness.mockServer?.use(
      http.get(`${API_URL}/v1/projects/:projectId/advisors/security`, () =>
        HttpResponse.json({
          lints: Array.from({ length: 25 }, (_, i) => ({
            name: 'rls_disabled',
            title: 'RLS disabled',
            description: 'Description',
            detail: `Table ${table(i)}`,
            // The last five are the most severe, so sorting must lift them.
            level: i >= 20 ? 'ERROR' : 'WARN',
            cache_key: `rls_disabled_${table(i)}`,
            metadata: { schema: 'public', name: table(i), type: 'table' },
          })),
        })
      )
    );
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'app_get_issue', {
      project_id: project.id,
      id: 'rls_disabled',
    });

    expect(result.isError).toBeFalsy();
    const issue = JSON.parse(textOf(result)) as Issue;
    expect(issue.severity).toBe('critical');
    expect(issue.affected_count).toBe(25);
    expect(issue.affected).toHaveLength(20);
    expect(issue.affected.map(({ severity }) => severity)).toEqual([
      ...Array(5).fill('critical'),
      ...Array(15).fill('warning'),
    ]);
  });

  test('app_get_issue with a category reads only that check', async () => {
    mockLints('security', [{ name: 'shared_name', level: 'ERROR' }]);
    mockLints('performance', [{ name: 'shared_name', level: 'WARN' }]);
    const read: string[] = [];
    harness.mockServer?.events.on('request:start', ({ request }) => {
      const advisor = new URL(request.url).pathname.match(
        /\/advisors\/(security|performance|run)$/
      )?.[1];
      if (advisor) read.push(advisor);
    });
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'app_get_issue', {
      project_id: project.id,
      id: 'shared_name',
      category: 'performance',
    });

    expect(result.isError).toBeFalsy();
    const issue = JSON.parse(textOf(result)) as Issue;
    // The row's issue, not the other category's of the same id.
    expect(issue).toMatchObject({
      id: 'shared_name',
      category: 'performance',
      severity: 'warning',
    });
    expect(read).toEqual(['performance']);
  });

  test('app_get_issue with the wrong category is not found', async () => {
    mockLints('security', [{ name: 'only_check', level: 'WARN' }]);
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'app_get_issue', {
      project_id: project.id,
      id: 'only_check',
      category: 'performance',
    });

    expect(result.isError).toBe(true);
    expect(JSON.parse(textOf(result))).toEqual({
      error: {
        name: 'ToolCallerError',
        message:
          'The project has no issue "only_check". It may have been fixed since the issues were read.',
        code: 'issue_not_found',
      },
    });
  });

  test('app_get_issue is an error with a code for an unknown id', async () => {
    mockLints('security', [{ name: 'only_check', level: 'WARN' }]);
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'app_get_issue', {
      project_id: project.id,
      id: 'no_such_check',
    });

    expect(result.isError).toBe(true);
    // The view can say the issue is gone on the code; the text is for the model.
    expect(JSON.parse(textOf(result))).toEqual({
      error: {
        name: 'ToolCallerError',
        message:
          'The project has no issue "no_such_check". It may have been fixed since the issues were read.',
        code: 'issue_not_found',
      },
    });
  });

  test('app_get_issue does not call an issue unknown when a check failed', async () => {
    mockLints('security', [{ name: 'only_check', level: 'WARN' }]);
    harness.mockServer?.use(
      http.post(`${API_URL}/v2/projects/:projectId/advisors/run`, () =>
        HttpResponse.json({ message: 'Health is down' }, { status: 500 })
      )
    );
    const { project } = await createProjectFixture();
    const { client } = await setupApps();

    const result = await callView(client, 'app_get_issue', {
      project_id: project.id,
      id: 'no_such_check',
    });

    expect(result.isError).toBe(true);
    expect(JSON.parse(textOf(result))).toEqual({
      error: {
        name: 'ToolCallerError',
        message:
          'Could not find issue "no_such_check", but the health check could not be read, so it may still exist.',
      },
    });
  });

  test('app_get_issue takes no project_id on a project-scoped server', async () => {
    mockLints('security', [{ name: 'only_check', level: 'WARN' }]);
    const { project } = await createProjectFixture();
    const { client } = await setupApps({ projectId: project.id });

    const { tools } = await client.listTools();
    const tool = tools.find(({ name }) => name === 'app_get_issue');
    expect(tool?.inputSchema.properties).not.toHaveProperty('project_id');

    const result = await callView(client, 'app_get_issue', {
      id: 'only_check',
    });
    expect(result.isError).toBeFalsy();
    expect((JSON.parse(textOf(result)) as Issue).id).toBe('only_check');
  });
});
