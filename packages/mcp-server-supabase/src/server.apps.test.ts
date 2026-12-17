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
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  ACCESS_TOKEN,
  API_URL,
  createOrganization,
  createProject,
  createProjectFixture,
} from '../test/mocks.js';
import { callModernTool, createServerHarness } from '../test/server-harness.js';
import { DASHBOARD_URL_META_KEY } from './apps/index.js';
import { createSupabaseApiPlatform } from './platform/api-platform.js';
import {
  CREATE_BRANCH_UI_URI,
  CREATE_PROJECT_UI_URI,
  SHOW_ISSUES_UI_URI,
} from './resources/app-resources.js';
import { createSupabaseMcpServer } from './server.js';
import { APPS_CLIENT_CAPABILITIES, VIEW_URIS } from '../test/apps-fixtures.js';

const harness = createServerHarness();

beforeEach(() => harness.reset());
afterEach(() => harness.close());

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

  test('a cached issues view stays inline only when experimentalApps is false', async () => {
    const { client } = await harness.setupModern({
      experimentalApps: false,
      openaiPluginExtensions: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
    });

    const { contents } = await client.readResource({
      uri: SHOW_ISSUES_UI_URI,
    });
    const [content] = contents;
    expect(content?._meta).toEqual({
      ui: {
        csp: { connectDomains: [], resourceDomains: [] },
        prefersBorder: false,
        permissions: { clipboardWrite: {} },
      },
      'openai/ui': { availableDisplayModes: ['inline'] },
    });
    const html = content && 'text' in content ? content.text : '';
    const markers = [
      ...html.matchAll(
        /<meta name="supabase-display-modes" content="([^"]*)"/g
      ),
    ].map(([, modes]) => modes);
    expect(markers).toEqual(['inline']);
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
