import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import {
  Client,
  isInputRequiredResult,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type {
  CallToolResult,
  ClientOptions,
  InputRequiredResult,
  VersionNegotiationMode,
} from '@modelcontextprotocol/client';
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { http, HttpResponse, passthrough } from 'msw';
import type { SetupServer } from 'msw/node';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  ACCESS_TOKEN,
  API_URL,
  createOrganization,
  createProject,
  createProjectFixture,
  MCP_CLIENT_NAME,
  MCP_CLIENT_VERSION,
  mockBranches,
  setupMockApis,
} from '../../test/mocks.js';
import {
  CURRENT_ELICITATION_TOOLS,
  MODERN_PROTOCOL_VERSION,
} from '../types.js';
import {
  describeRequest,
  type LocalHttpEntry,
  startLocalHttpEntry,
  type LocalHttpEntryOptions,
} from './local-http-entry.js';

const AUTH_HEADERS = { Authorization: `Bearer ${ACCESS_TOKEN}` };

/** Reserves an ephemeral port or proves a known port is free, then releases it. */
async function bindAndReleasePort(port = 0): Promise<number> {
  const probe = createServer();
  probe.listen(port, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  probe.close();
  await once(probe, 'close');
  if (!address || typeof address === 'string') {
    throw new Error('expected a TCP address');
  }
  return address.port;
}

let mockServer!: SetupServer;
let entry!: LocalHttpEntry;
let logLines!: string[];
const cleanups: Array<() => Promise<void>> = [];

async function startEntry(
  options: Omit<LocalHttpEntryOptions, 'port' | 'log'> = {}
) {
  const started = await startLocalHttpEntry({
    port: 0,
    log: (line) => logLines.push(line),
    ...options,
  });
  const apiOrigin = new URL(options.apiUrl ?? API_URL).origin;
  // Let intercepted MCP traffic reach the real loopback socket.
  mockServer.use(
    http.all(`${new URL(started.url).origin}/*`, () => passthrough()),
    // Modern HTTP has no legacy initialize User-Agent to assert.
    http.get(`${apiOrigin}/v1/projects/:projectId/secrets`, ({ request }) =>
      request.headers.get('authorization') === AUTH_HEADERS.Authorization
        ? HttpResponse.json([])
        : HttpResponse.json({ message: 'Unauthorized' }, { status: 401 })
    )
  );
  return started;
}

beforeEach(async () => {
  // Modern stateless requests do not run the platform's onInitialize telemetry.
  mockServer = setupMockApis({ expectedUserAgent: null });
  logLines = [];
  entry = await startEntry();
});

afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  } finally {
    vi.restoreAllMocks();
    await entry.close();
    mockServer.close();
  }
});

async function connect(
  mode: VersionNegotiationMode,
  query = 'read_only=true',
  options: ClientOptions = {}
) {
  const transport = new StreamableHTTPClientTransport(
    new URL(`${entry.url}?${query}`),
    { requestInit: { headers: AUTH_HEADERS } }
  );
  const client = new Client(
    { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
    { ...options, versionNegotiation: { mode } }
  );
  await client.connect(transport);
  cleanups.push(() => client.close());
  return client;
}

function toolOutput(result: CallToolResult) {
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const [content] = result.content;
  if (content?.type !== 'text') throw new Error('expected a text tool result');
  return JSON.parse(content.text);
}

/** Connects a modern client that sends exactly the given headers. */
async function connectWithHeaders(headers: Record<string, string>) {
  const transport = new StreamableHTTPClientTransport(new URL(entry.url), {
    requestInit: { headers },
  });
  const client = new Client(
    { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
    { versionNegotiation: { mode: { pin: MODERN_PROTOCOL_VERSION } } }
  );
  await client.connect(transport);
  cleanups.push(() => client.close());
  return client;
}

/** Records the Authorization header of every Management API project list. */
function recordProjectListAuthorization() {
  const seen: Array<string | null> = [];
  mockServer.use(
    http.get(`${API_URL}/v1/projects`, ({ request }) => {
      seen.push(request.headers.get('authorization'));
      return HttpResponse.json([]);
    })
  );
  return seen;
}

describe('startLocalHttpEntry', () => {
  test('serves a modern client', async () => {
    const client = await connect({ pin: MODERN_PROTOCOL_VERSION });

    const { tools } = await client.listTools();
    expect(client.getProtocolEra()).toBe('modern');
    expect(tools.map((tool) => tool.name)).toContain('list_projects');

    const result = await client.callTool({
      name: 'search_docs',
      arguments: {
        graphql_query:
          '{ searchDocs(query: "typescript") { nodes { title href } } }',
      },
    });
    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([
      { type: 'text', text: JSON.stringify({ result: { dummy: true } }) },
    ]);
  });

  test('serves a legacy client', async () => {
    const client = await connect('legacy');

    const { tools } = await client.listTools();
    expect(client.getProtocolEra()).toBe('legacy');
    expect(tools.map((tool) => tool.name)).toContain('list_projects');
  });

  test('logs one line per request', async () => {
    const legacy = await connect('legacy');
    await legacy.listTools();
    const modern = await connect({ pin: MODERN_PROTOCOL_VERSION });
    await modern.listTools();

    expect(logLines).toContainEqual(
      expect.stringMatching(
        /^initialize\s+test-client\/1\.0\.0\s+\(2025-\d\d-\d\d\)/
      )
    );
    const client = `${MCP_CLIENT_NAME}/${MCP_CLIENT_VERSION}`;
    expect(logLines).toContain(
      `${'tools/list'.padEnd(28)}  ${client.padEnd(24)}  (${MODERN_PROTOCOL_VERSION})`
    );
    expect(logLines.every((line) => !line.includes(ACCESS_TOKEN))).toBe(true);
  });

  test('logs only the current request elicitation subtree', () => {
    const sensitive = 'SENSITIVE_FIXTURE_MUST_NOT_APPEAR';
    for (const elicitation of [
      undefined,
      {},
      { form: {} },
      { url: {} },
      { form: {}, url: {} },
    ]) {
      const capabilities = {
        ...(elicitation === undefined ? {} : { elicitation }),
        experimental: { private: { marker: sensitive } },
      };
      const initialize = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          clientInfo: { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
          capabilities,
        },
      };
      const call = {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'create_edge_function_secret',
          arguments: { name: sensitive, value: sensitive },
          requestState: sensitive,
          inputResponses: {
            store_secret: { action: 'accept', content: { value: sensitive } },
          },
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: MODERN_PROTOCOL_VERSION,
            [CLIENT_CAPABILITIES_META_KEY]: capabilities,
            private: sensitive,
          },
        },
      };
      for (const request of [initialize, call]) {
        const line = describeRequest(request);
        expect(line.split('  elicitation=')[1]).toBe(
          JSON.stringify(elicitation) ?? 'absent'
        );
        expect(line).not.toContain(sensitive);
      }
    }

    const legacyCall = describeRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'create_edge_function_secret', arguments: {} },
    });
    expect(legacyCall).toContain('(legacy)  elicitation=absent');
  });

  test.each([
    ...CURRENT_ELICITATION_TOOLS,
    'create_edge_function_secret',
  ] as const)(
    'keeps the diagnostic elicitation suffix for %s tool calls',
    (name) => {
      const line = describeRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name,
          arguments: {},
          _meta: {
            [CLIENT_CAPABILITIES_META_KEY]: { elicitation: { url: {} } },
          },
        },
      });
      expect(line).toContain('elicitation=');
    }
  );

  test.each(['list_projects', 'get_cost', 'constructor'])(
    'omits the diagnostic elicitation suffix for unrelated %s tool calls',
    (name) => {
      const line = describeRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name,
          arguments: {},
          _meta: {
            [CLIENT_CAPABILITIES_META_KEY]: { elicitation: { url: {} } },
          },
        },
      });
      expect(line).toContain(`tools/call ${name}`);
      expect(line).not.toContain('elicitation=');
    }
  );

  test('rejects a request without a bearer token', async () => {
    const response = await fetch(entry.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBeNull();
    await expect(response.json()).resolves.toEqual({
      error: 'missing bearer token',
    });
  });

  test('ungated OAuth mode rejects a browser Origin', async () => {
    await entry.close();
    entry = await startEntry({ tokenSource: async () => 'oauth-token' });

    const response = await fetch(entry.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    expect(response.status).toBe(403);
  });

  test('default mode does not reject a browser Origin', async () => {
    const client = await connectWithHeaders({
      ...AUTH_HEADERS,
      origin: 'https://evil.example',
    });

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('list_projects');
  });

  test.each<{ label: string; headers: Record<string, string> }>([
    { label: 'no bearer', headers: {} },
    {
      label: 'an unrelated bearer',
      headers: { Authorization: 'Bearer client-token' },
    },
  ])(
    'ungated OAuth mode serves a client with $label and reads the token source on every request',
    async ({ headers }) => {
      const issued: string[] = [];
      await entry.close();
      entry = await startEntry({
        tokenSource: async () => {
          const token = `oauth-token-${issued.length + 1}`;
          issued.push(token);
          return token;
        },
      });
      const seen = recordProjectListAuthorization();
      const client = await connectWithHeaders(headers);

      for (let call = 0; call < 2; call++) {
        const result = await client.callTool({
          name: 'list_projects',
          arguments: {},
        });
        expect(result.isError, JSON.stringify(result)).not.toBe(true);
      }

      expect(seen).toHaveLength(2);
      expect(seen[0]).toMatch(/^Bearer oauth-token-\d+$/);
      expect(seen[1]).toMatch(/^Bearer oauth-token-\d+$/);
      expect(seen[0]).not.toBe(seen[1]);
      expect(issued.map((token) => `Bearer ${token}`)).toEqual(
        expect.arrayContaining(seen)
      );
    }
  );

  test.each([
    {
      label: 'omitted API and template',
      apiUrl: undefined,
      secretUrlTemplate: undefined,
      expectedUrl:
        'https://supabase.com/dashboard/mcp/secrets?ref=project&name=HTTP_SECRET',
    },
    {
      label: 'canonical green API',
      apiUrl: 'HTTPS://API.SUPABASE.GREEN:443/',
      secretUrlTemplate: undefined,
      expectedUrl:
        'https://supabase.green/dashboard/mcp/secrets?ref=project&name=HTTP_SECRET',
    },
    {
      label: 'explicit override of the green default',
      apiUrl: 'https://api.supabase.green',
      secretUrlTemplate: 'https://example.com/secrets/{ref}?key={name}',
      expectedUrl: 'https://example.com/secrets/project?key=HTTP_SECRET',
    },
    {
      label: 'custom API with an explicit template',
      apiUrl: 'http://127.0.0.1:9999',
      secretUrlTemplate: 'http://127.0.0.1:8082/secrets/{ref}?key={name}',
      expectedUrl: 'http://127.0.0.1:8082/secrets/project?key=HTTP_SECRET',
    },
  ])('uses $label for a scoped URL continuation', async (options) => {
    await entry.close();
    entry = await startEntry({
      apiUrl: options.apiUrl,
      secretUrlTemplate: options.secretUrlTemplate,
    });
    const client = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      'project_ref=project&features=functions&read_only=false',
      {
        capabilities: { elicitation: { url: {} } },
        inputRequired: { autoFulfill: false },
      }
    );
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain(
      'create_edge_function_secret'
    );
    const params = {
      name: 'create_edge_function_secret',
      arguments: { name: 'HTTP_SECRET' },
    };
    const first = (await client.request(
      { method: 'tools/call', params },
      { allowInputRequired: true }
    )) as CallToolResult | InputRequiredResult;
    if (!isInputRequiredResult(first)) {
      throw new Error('expected an input_required result');
    }
    expect(first.inputRequests?.store_secret).toMatchObject({
      method: 'elicitation/create',
      params: { mode: 'url', url: options.expectedUrl },
    });
    const cancelled = (await client.request({
      method: 'tools/call',
      params: {
        ...params,
        requestState: first.requestState,
        inputResponses: { store_secret: { action: 'cancel' } },
      },
    })) as CallToolResult;
    expect(cancelled.structuredContent).toEqual({ status: 'cancelled' });
  });

  test('requires an explicit template for an unknown API origin', async () => {
    await expect(
      startLocalHttpEntry({
        port: 0,
        apiUrl: 'https://api.supabase.green.example.com',
      })
    ).rejects.toBeInstanceOf(Error);
  });

  test.each([
    { label: 'an explicitly empty template', value: '' },
    {
      label: 'a relative template with both placeholders',
      value: '/dashboard/mcp/secrets?ref={ref}&name={name}',
    },
    {
      label: 'an absolute template missing the name placeholder',
      value: 'https://example.com/secrets?ref={ref}',
    },
    {
      label: 'an absolute template missing the ref placeholder',
      value: 'https://example.com/secrets?name={name}',
    },
  ])(
    'rejects a malformed resolved secret URL template ($label) before binding a listener',
    async ({ value }) => {
      const port = await bindAndReleasePort();
      let started: LocalHttpEntry | undefined;
      let caught: unknown;
      try {
        started = await startLocalHttpEntry({ port, secretUrlTemplate: value });
      } catch (error) {
        caught = error;
      } finally {
        // Close an unexpectedly successful startup so a failing assertion
        // cannot leave a listener behind.
        if (started) await started.close();
      }
      expect(caught).toBeInstanceOf(Error);
      await bindAndReleasePort(port);
    }
  );

  test.each<{
    label: string;
    capabilities: NonNullable<ClientOptions['capabilities']>;
    listed: boolean;
    mode?: VersionNegotiationMode;
  }>([
    { label: 'absent elicitation', capabilities: {}, listed: false },
    {
      label: 'empty elicitation modes',
      capabilities: { elicitation: {} },
      listed: false,
    },
    {
      label: 'form-only elicitation',
      capabilities: { elicitation: { form: {} } },
      listed: false,
    },
    {
      label: 'form and URL elicitation',
      capabilities: { elicitation: { form: {}, url: {} } },
      listed: true,
    },
    {
      label: 'legacy without elicitation',
      mode: 'legacy',
      capabilities: {},
      listed: false,
    },
  ])(
    'keeps secret tool visibility request-scoped for $label',
    async ({ mode, capabilities, listed }) => {
      const query = 'project_ref=project&features=functions&read_only=false';
      const urlClient = await connect({ pin: MODERN_PROTOCOL_VERSION }, query, {
        capabilities: { elicitation: { url: {} } },
      });
      const { tools: urlTools } = await urlClient.listTools();
      expect(urlTools.map((tool) => tool.name)).toContain(
        'create_edge_function_secret'
      );

      const client = await connect(
        mode ?? { pin: MODERN_PROTOCOL_VERSION },
        query,
        { capabilities }
      );
      const { tools } = await client.listTools();
      expect(tools).toEqual(
        listed
          ? urlTools
          : urlTools.filter(
              (tool) => tool.name !== 'create_edge_function_secret'
            )
      );
      expect((await urlClient.listTools()).tools).toEqual(urlTools);
    }
  );

  test.each(['features=functions&read_only=true', 'features=database'])(
    'does not expose secret collection with %s',
    async (query) => {
      const client = await connect({ pin: MODERN_PROTOCOL_VERSION }, query, {
        capabilities: { elicitation: { url: {} } },
      });
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).not.toContain(
        'create_edge_function_secret'
      );
    }
  );

  test('keeps URL capability and metadata permission checks on the HTTP path', async () => {
    const unsupported = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      'project_ref=project&features=functions'
    );
    const params = {
      name: 'create_edge_function_secret',
      arguments: { name: 'HTTP_SECRET' },
    };
    const unsupportedResult = await unsupported.callTool(params);
    expect(unsupportedResult.structuredContent).toEqual({
      status: 'unsupported_client',
    });
    mockServer.use(
      http.get(`${API_URL}/v1/projects/project/secrets`, () =>
        HttpResponse.json({ message: 'Forbidden' }, { status: 403 })
      )
    );
    const client = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      'project_ref=project&features=functions',
      {
        capabilities: { elicitation: { url: {} } },
        inputRequired: { autoFulfill: false },
      }
    );
    const denied = (await client.request(
      { method: 'tools/call', params },
      { allowInputRequired: true }
    )) as CallToolResult | InputRequiredResult;
    expect(isInputRequiredResult(denied)).toBe(false);
    expect(denied).toMatchObject({ isError: true });
  });

  test('keeps HTTP confirmations valid past the secret TTL and expires each flow at its own TTL', async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const client = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      'features=account,branching,functions',
      {
        capabilities: { elicitation: { form: {}, url: {} } },
        inputRequired: { autoFulfill: false },
      }
    );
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

    const result = (await client.request(
      {
        method: 'tools/call',
        params: {
          name: 'create_branch',
          arguments: { project_id: project.id, name: 'feature' },
        },
      },
      { allowInputRequired: true }
    )) as CallToolResult | InputRequiredResult;

    if (!isInputRequiredResult(result)) {
      throw new Error('expected an input_required result');
    }
    expect(result.inputRequests?.confirm_cost).toMatchObject({
      method: 'elicitation/create',
      params: { mode: 'form' },
    });
    expect(mockBranches.size).toBe(0);
    const secret = (await client.request(
      {
        method: 'tools/call',
        params: {
          name: 'create_edge_function_secret',
          arguments: { project_id: project.id, name: 'HTTP_SECRET' },
        },
      },
      { allowInputRequired: true }
    )) as CallToolResult | InputRequiredResult;
    expect(secret).toMatchObject({
      inputRequests: {
        store_secret: { method: 'elicitation/create', params: { mode: 'url' } },
      },
    });
    if (!isInputRequiredResult(secret)) {
      throw new Error('expected an input_required result');
    }
    // AI-1438. A URL secret link expires at 120 s, while the confirmation
    // remains usable at 161 s and expires after its own 600 s lifetime.
    // The earlier shared-TTL test expected both to expire after 120 s.
    clock.mockReturnValue(now + 121_000);
    const secretExpired = (await client.request(
      {
        method: 'tools/call',
        params: {
          name: 'create_edge_function_secret',
          arguments: { project_id: project.id, name: 'HTTP_SECRET' },
          requestState: secret.requestState,
          inputResponses: { store_secret: { action: 'accept', content: {} } },
        },
      },
      { allowInputRequired: true }
    )) as CallToolResult | InputRequiredResult;
    expect(isInputRequiredResult(secretExpired)).toBe(false);
    expect(secretExpired).toMatchObject({
      isError: true,
      structuredContent: {
        status: 'expired',
        message: expect.stringContaining('expired after 2 minutes'),
      },
    });

    clock.mockReturnValue(now + 161_000);
    const confirmed = (await client.request(
      {
        method: 'tools/call',
        params: {
          name: 'create_branch',
          arguments: { project_id: project.id, name: 'feature' },
          requestState: result.requestState,
          inputResponses: { confirm_cost: { action: 'decline' } },
        },
      },
      { allowInputRequired: true }
    )) as CallToolResult | InputRequiredResult;
    expect(isInputRequiredResult(confirmed)).toBe(false);
    expect(confirmed).toMatchObject({
      structuredContent: { status: 'declined' },
    });
    expect(mockBranches.size).toBe(0);

    clock.mockReturnValue(now + 601_000);
    const confirmationExpired = (await client.request(
      {
        method: 'tools/call',
        params: {
          name: 'create_branch',
          arguments: { project_id: project.id, name: 'feature' },
          requestState: result.requestState,
          inputResponses: { confirm_cost: { action: 'accept', content: {} } },
        },
      },
      { allowInputRequired: true }
    )) as CallToolResult | InputRequiredResult;
    expect(isInputRequiredResult(confirmationExpired)).toBe(false);
    expect(confirmationExpired).toMatchObject({
      isError: true,
      structuredContent: {
        status: 'expired',
        message: expect.stringContaining('expired after 10 minutes'),
      },
    });
    expect(mockBranches.size).toBe(0);
  });

  test.each(['execute_sql', 'apply_migration'] as const)(
    '%s confirms destructive SQL for form clients and preserves no-form execution',
    async (tool) => {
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
      cleanups.push(() => project.destroy());
      project.status = 'ACTIVE_HEALTHY';
      await project.db.exec('create table films (id int)');

      const query = `features=database&read_only=false&project_ref=${project.id}`;
      const formClient = await connect(
        { pin: MODERN_PROTOCOL_VERSION },
        query,
        {
          capabilities: { elicitation: { form: {} } },
          inputRequired: { autoFulfill: false },
        }
      );
      const params = {
        name: tool,
        arguments: {
          query: 'drop table films;',
          ...(tool === 'apply_migration' ? { name: 'drop_films' } : {}),
        },
      };
      const first = (await formClient.request(
        { method: 'tools/call', params },
        { allowInputRequired: true }
      )) as CallToolResult | InputRequiredResult;

      if (!isInputRequiredResult(first)) {
        throw new Error('expected an input_required result');
      }
      expect(first.inputRequests?.confirm_destructive).toMatchObject({
        method: 'elicitation/create',
        params: { mode: 'form' },
      });
      expect(
        (await project.db.query("select to_regclass('public.films') as name"))
          .rows
      ).toEqual([{ name: 'films' }]);
      expect(project.migrations).toEqual([]);

      const accepted = (await formClient.request(
        {
          method: 'tools/call',
          params: {
            ...params,
            requestState: first.requestState,
            inputResponses: {
              confirm_destructive: { action: 'accept', content: {} },
            },
          },
        },
        { allowInputRequired: true }
      )) as CallToolResult | InputRequiredResult;

      if (isInputRequiredResult(accepted)) {
        throw new Error(
          'expected accepted SQL to execute without re-prompting'
        );
      }
      expect(accepted.isError).toBeFalsy();
      expect(
        (await project.db.query("select to_regclass('public.films') as name"))
          .rows
      ).toEqual([{ name: null }]);

      await project.db.exec('create table films (id int)');
      const noFormClient = await connect(
        { pin: MODERN_PROTOCOL_VERSION },
        query,
        { inputRequired: { autoFulfill: false } }
      );
      const unconfirmed = (await noFormClient.request(
        { method: 'tools/call', params },
        { allowInputRequired: true }
      )) as CallToolResult | InputRequiredResult;

      if (isInputRequiredResult(unconfirmed)) {
        throw new Error('expected no-form SQL to execute without elicitation');
      }
      expect(unconfirmed.isError).toBeFalsy();
      expect(
        (await project.db.query("select to_regclass('public.films') as name"))
          .rows
      ).toEqual([{ name: null }]);
    }
  );

  test.each([
    '',
    ' , ',
    'execute_sql',
    'apply_migration',
    'create_project,create_branch,execute_sql,apply_migration',
  ])('isolates SQL skips and preserves cost eligibility: %j', async (skip) => {
    const org = await createOrganization({
      name: 'My Org',
      plan: 'pro',
      allowed_release_channels: ['ga'],
    });
    const project = await createProject({
      name: 'Project 1',
      region: 'us-east-1',
      organization_id: org.id,
    });
    cleanups.push(() => project.destroy());
    project.status = 'ACTIVE_HEALTHY';
    const client = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      `features=account,branching,database&skip_elicitations=${encodeURIComponent(skip)}`,
      {
        capabilities: { elicitation: { form: {} } },
        inputRequired: { autoFulfill: false },
      }
    );

    for (const tool of ['execute_sql', 'apply_migration'] as const) {
      await project.db.exec('create table films (id int)');
      const result = (await client.request(
        {
          method: 'tools/call',
          params: {
            name: tool,
            arguments: {
              project_id: project.id,
              query: 'drop table films;',
              ...(tool === 'apply_migration' ? { name: 'drop_films' } : {}),
            },
          },
        },
        { allowInputRequired: true }
      )) as CallToolResult | InputRequiredResult;
      if (skip.includes(tool)) {
        expect(isInputRequiredResult(result)).toBe(false);
        expect((result as CallToolResult).isError).toBeFalsy();
        expect(
          (await project.db.query("select to_regclass('public.films') as name"))
            .rows
        ).toEqual([{ name: null }]);
      } else {
        expect(isInputRequiredResult(result)).toBe(true);
        expect(
          (result as InputRequiredResult).inputRequests?.confirm_destructive
        ).toMatchObject({
          method: 'elicitation/create',
          params: { mode: 'form' },
        });
        expect(
          (await project.db.query("select to_regclass('public.films') as name"))
            .rows
        ).toEqual([{ name: 'films' }]);
        await project.db.exec('drop table films');
      }
    }

    const { tools } = await client.listTools();
    for (const name of ['create_project', 'create_branch']) {
      expect(
        tools
          .find((tool) => tool.name === name)
          ?.inputSchema.required?.includes('confirm_cost_id') ?? false
      ).toBe(skip.includes(name));
    }
    for (const name of ['get_cost', 'confirm_cost']) {
      const cost = tools.find((tool) => tool.name === name);
      if (skip.includes('create_project')) {
        expect(cost?.inputSchema.properties?.type).toMatchObject({
          enum: ['project', 'branch'],
        });
      } else {
        expect(cost).toBeUndefined();
      }
    }
  });

  test.each([
    'create_project',
    'create_branch',
    ' create_project, ,create_branch ',
    'create_project,create_branch,execute_sql,apply_migration',
  ])('uses legacy confirmation only for skipped tools: %s', async (skip) => {
    const client = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      `features=account,branching&skip_elicitations=${encodeURIComponent(skip)}`,
      {
        capabilities: { elicitation: { form: {} } },
        inputRequired: { autoFulfill: false },
      }
    );
    const org = await createOrganization({
      name: 'Paid Org',
      plan: 'pro',
      allowed_release_channels: ['ga'],
    });
    const project = await createProject({
      name: 'Existing Project',
      region: 'us-east-1',
      organization_id: org.id,
    });
    project.status = 'ACTIVE_HEALTHY';
    const { tools } = await client.listTools();

    for (const type of ['project', 'branch'] as const) {
      const name = `create_${type}` as const;
      const skipped = skip.includes(name);
      const tool = tools.find((tool) => tool.name === name)!;
      expect(
        tool.inputSchema.required?.includes('confirm_cost_id') ?? false
      ).toBe(skipped);
      const args =
        type === 'project'
          ? {
              name: 'New Project',
              organization_id: org.id,
              region: 'us-east-1',
            }
          : { name: 'feature', project_id: project.id };
      const result = (await client.request(
        { method: 'tools/call', params: { name, arguments: args } },
        { allowInputRequired: true }
      )) as CallToolResult | InputRequiredResult;
      if (!skipped) {
        expect(isInputRequiredResult(result), JSON.stringify(result)).toBe(
          true
        );
        expect(
          (result as InputRequiredResult).inputRequests?.confirm_cost
        ).toMatchObject({
          method: 'elicitation/create',
          params: { mode: 'form' },
        });
        continue;
      }

      // Skipping the prompt does not waive the existing cost confirmation.
      expect(isInputRequiredResult(result)).toBe(false);
      expect((result as CallToolResult).isError).toBe(true);
      const cost = await client.callTool({
        name: 'get_cost',
        arguments: { type, organization_id: org.id },
      });
      const confirmed = await client.callTool({
        name: 'confirm_cost',
        arguments: toolOutput(cost),
      });
      const created = await client.callTool({
        name,
        arguments: {
          ...args,
          confirm_cost_id: toolOutput(confirmed).confirmation_id,
        },
      });
      expect(toolOutput(created)).toMatchObject({ name: args.name });
    }

    // The same process must not retain a previous request's skips.
    const unchanged = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      'features=account,branching',
      { capabilities: { elicitation: { form: {} } } }
    );
    const defaults = await unchanged.listTools();
    expect(defaults.tools.map((tool) => tool.name)).not.toContain(
      'confirm_cost'
    );
    const again = await client.listTools();
    expect(again.tools).toEqual(tools);
  });

  test.each(['', 'execute_sql', 'run_notebook'])(
    'notebook run confirmation respects HTTP skip_elicitations=%j',
    async (skip) => {
      const skipped = skip === 'run_notebook';
      const { project } = await createProjectFixture();
      await project.db.exec('create table films (id int)');
      const notebook = project.createNotebook({
        name: 'HTTP execution',
        content: {
          schema_version: 1,
          cells: [
            {
              id: 'first',
              type: 'database',
              sql: 'create table notebook_probe (id int)',
              row_limit: 100,
            },
            {
              id: 'last',
              type: 'database',
              sql: 'drop table films',
              row_limit: 100,
            },
          ],
        },
      });
      const client = await connect(
        { pin: MODERN_PROTOCOL_VERSION },
        `project_ref=${project.id}&features=notebooks,database&skip_elicitations=${skip}`,
        {
          capabilities: { elicitation: { form: {} } },
          inputRequired: { autoFulfill: false },
        }
      );
      const result = (await client.request(
        {
          method: 'tools/call',
          params: {
            name: 'run_notebook',
            arguments: {
              notebook_id: notebook.id,
              expected_updated_at: notebook.attributes.updated_at,
            },
          },
        },
        { allowInputRequired: true }
      )) as CallToolResult | InputRequiredResult;
      expect(isInputRequiredResult(result)).toBe(!skipped);
      if (!isInputRequiredResult(result)) {
        expect(result.isError).toBeFalsy();
      }
      expect(
        (
          await project.db.query(
            "select to_regclass('public.notebook_probe') as name"
          )
        ).rows
      ).toEqual([{ name: skipped ? 'notebook_probe' : null }]);
      expect(
        (await project.db.query("select to_regclass('public.films') as name"))
          .rows
      ).toEqual([{ name: skipped ? null : 'films' }]);
    }
  );

  test('a green API URL sends notebook confirmation and notebook links to the green dashboard', async () => {
    await entry.close();
    entry = await startEntry({ apiUrl: 'https://api.supabase.green' });
    const { project } = await createProjectFixture();
    const notebook = project.createNotebook({
      name: 'Green notebook',
      content: {
        schema_version: 1,
        cells: [
          {
            id: 'update',
            type: 'database',
            sql: "update films set title = 'x' where id = 1",
            row_limit: 100,
          },
        ],
      },
    });
    mockServer.use(
      http.get(
        'https://api.supabase.green/v2/projects/:ref/notebooks/:id',
        () =>
          HttpResponse.json({
            data: {
              type: 'notebook',
              id: notebook.id,
              attributes: { ...notebook.attributes, content: notebook.content },
            },
          })
      ),
      http.get('https://api.supabase.green/v2/projects/:ref/notebooks', () =>
        HttpResponse.json({
          data: [
            {
              type: 'notebook',
              id: notebook.id,
              attributes: notebook.attributes,
            },
          ],
          links: { next: null },
        })
      ),
      http.post('https://api.supabase.green/v2/projects/:ref/notebooks', () =>
        HttpResponse.json({
          data: {
            type: 'notebook',
            id: notebook.id,
            attributes: { ...notebook.attributes, content: notebook.content },
          },
        })
      )
    );
    const client = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      `project_ref=${project.id}&features=notebooks&read_only=false`,
      {
        capabilities: { elicitation: { form: {} } },
        inputRequired: { autoFulfill: false },
      }
    );

    const result = (await client.request(
      {
        method: 'tools/call',
        params: {
          name: 'run_notebook',
          arguments: {
            notebook_id: notebook.id,
            expected_updated_at: notebook.attributes.updated_at,
          },
        },
      },
      { allowInputRequired: true }
    )) as CallToolResult | InputRequiredResult;

    if (!isInputRequiredResult(result)) {
      throw new Error('expected notebook confirmation');
    }
    const params = result.inputRequests?.confirm_run?.params;
    if (!params || !('message' in params)) {
      throw new Error('expected form confirmation');
    }
    expect(params.message.split('\n').at(-1)).toBe(
      `Run notebook? https://supabase.green/dashboard/project/${project.id}/explorer/notebook/${notebook.id}`
    );
    const created = toolOutput(
      await client.callTool({
        name: 'create_notebook',
        arguments: {
          name: 'Green notebook',
          content: {
            cells: [
              {
                type: 'database',
                sql: "update films set title = 'x' where id = 1",
                row_limit: 100,
              },
            ],
          },
        },
      })
    );
    const greenUrl = `https://supabase.green/dashboard/project/${project.id}/explorer/notebook/${notebook.id}`;
    expect(created.url).toBe(greenUrl);
    const fetched = toolOutput(
      await client.callTool({
        name: 'get_notebook',
        arguments: { notebook_id: notebook.id },
      })
    );
    expect(fetched.url).toBe(greenUrl);
    const listed = toolOutput(
      await client.callTool({ name: 'list_notebooks', arguments: {} })
    );
    expect(listed.notebooks.map((n: { url: string }) => n.url)).toEqual([
      greenUrl,
    ]);
  });

  test.each(['', ' , '])(
    'keeps elicitation defaults for blank CSV %j',
    async (skip) => {
      const client = await connect(
        { pin: MODERN_PROTOCOL_VERSION },
        `features=account,branching&skip_elicitations=${encodeURIComponent(skip)}`,
        { capabilities: { elicitation: { form: {} } } }
      );
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).not.toContain('confirm_cost');
      for (const name of ['create_project', 'create_branch']) {
        expect(
          tools.find((tool) => tool.name === name)?.inputSchema.properties
        ).not.toHaveProperty('confirm_cost_id');
      }
    }
  );

  test.each(['unknown', 'Create_Project'])(
    'rejects unsupported skip name %s over HTTP',
    async (skip) => {
      const response = await fetch(`${entry.url}?skip_elicitations=${skip}`, {
        method: 'POST',
        headers: { ...AUTH_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toHaveProperty('error');
    }
  );

  test.each([
    'skip_elicitations=create_project&skip_elicitations=create_branch',
    'skip_elicitations=create_project&skip_elicitations=create_project',
    'skip_elicitations=&skip_elicitations=',
    'skip_elicitations=execute_sql&skip_elicitations=create_branch',
    'skip_elicitations[]=create_branch',
    'skip_elicitations[0]=create_project',
    'skip_elicitations[tool]=create_branch',
    'skip_elicitations%5B%5D=create_branch',
    'skip_elicitations[tool][name]=create_project',
    'skip_elicitations=create_project&skip_elicitations[]=create_branch',
  ])('rejects non-string skip query shapes: %s', async (query) => {
    const response = await fetch(`${entry.url}?${query}`, {
      method: 'POST',
      headers: { ...AUTH_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toHaveProperty('error');
  });

  test('preserves last-value normalization for unrelated query parameters', async () => {
    const client = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      'features=database&features=account,branching&read_only=true&read_only=false&skip_elicitations=create_branch',
      { capabilities: { elicitation: { form: {} } } }
    );
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).not.toContain('execute_sql');
    expect(
      tools.find((tool) => tool.name === 'create_project')?.inputSchema
        .properties
    ).not.toHaveProperty('confirm_cost_id');
    expect(
      tools.find((tool) => tool.name === 'create_branch')?.inputSchema.required
    ).toContain('confirm_cost_id');
  });

  test('skips cannot restore tools excluded by read-only mode', async () => {
    const client = await connect(
      { pin: MODERN_PROTOCOL_VERSION },
      'features=account,branching&read_only=true&skip_elicitations=create_project,create_branch',
      { capabilities: { elicitation: { form: {} } } }
    );
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).not.toContain('create_project');
    expect(tools.map((tool) => tool.name)).not.toContain('create_branch');
    const result = await client.callTool({
      name: 'create_project',
      arguments: {
        name: 'Forbidden',
        organization_id: 'org',
        region: 'us-east-1',
        confirm_cost_id: 'invalid',
      },
    });
    expect(result.isError).toBe(true);
  });

  describe('startup options', () => {
    /** Sends a raw request so the `Host` header goes out as given. */
    async function statusWithHost(host: string) {
      const req = httpRequest(entry.url, { method: 'POST', headers: { host } });
      req.end();
      const [response] = await once(req, 'response');
      response.resume();
      return response.statusCode;
    }

    async function connectWithToken(token: string, query = '') {
      const transport = new StreamableHTTPClientTransport(
        new URL(`${entry.url}?${query}`),
        { requestInit: { headers: { Authorization: `Bearer ${token}` } } }
      );
      const client = new Client({
        name: MCP_CLIENT_NAME,
        version: MCP_CLIENT_VERSION,
      });
      await client.connect(transport);
      cleanups.push(() => client.close());
      return client;
    }

    test('accepts an extra allowed host', async () => {
      expect(await statusWithHost('host.docker.internal')).toBe(403);

      await entry.close();
      entry = await startEntry({ allowedHosts: ['host.docker.internal'] });
      // 401 means the host check passed and the bearer check ran.
      expect(await statusWithHost('host.docker.internal')).toBe(401);
      expect(await statusWithHost('evil.example.com')).toBe(403);
    });

    test('requires the HTTP token and calls the API with the access token', async () => {
      await entry.close();
      entry = await startEntry({
        bindAddress: '0.0.0.0',
        httpToken: 'run-token',
        accessToken: ACCESS_TOKEN,
      });
      expect(new URL(entry.url).hostname).toBe('127.0.0.1');

      const rejected = await fetch(entry.url, {
        method: 'POST',
        headers: { ...AUTH_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(rejected.status).toBe(401);
      expect(await rejected.json()).toEqual({ error: 'invalid bearer token' });

      const client = await connectWithToken('run-token', 'read_only=true');
      const result = await client.callTool({
        name: 'list_projects',
        arguments: {},
      });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
    });

    test.each([
      { label: 'a non-loopback bind without a token', bindAddress: '0.0.0.0' },
      { label: 'an empty token', httpToken: '', accessToken: ACCESS_TOKEN },
      { label: 'a token without an access token', httpToken: 'run-token' },
      {
        label: 'OAuth on a non-loopback bind without a token',
        bindAddress: '0.0.0.0',
        tokenSource: async () => 'oauth-token',
      },
      { label: 'an unknown startup feature', features: ['everything'] },
      { label: 'an unknown startup skip', skipElicitations: ['drop_table'] },
    ])('rejects $label before binding', async ({ label: _, ...options }) => {
      await expect(
        startLocalHttpEntry({ port: 0, ...options })
      ).rejects.toBeInstanceOf(Error);
    });

    test.each([
      {
        label: 'OAuth together with an access token',
        options: {
          tokenSource: async () => 'oauth-token',
          accessToken: ACCESS_TOKEN,
        },
        names: [/--oauth/, /--access-token/],
      },
      {
        label: 'OAuth with an extra allowed host and no HTTP token',
        options: {
          tokenSource: async () => 'oauth-token',
          allowedHosts: ['host.docker.internal'],
        },
        names: [/--allowed-host/, /--http-token/],
      },
    ])('rejects $label and names the flags', async ({ options, names }) => {
      let started: LocalHttpEntry | undefined;
      let caught: unknown;
      try {
        started = await startLocalHttpEntry({ port: 0, ...options });
      } catch (error) {
        caught = error;
      } finally {
        // Close an unexpectedly successful startup so a failing assertion
        // cannot leave a listener behind.
        if (started) await started.close();
      }
      expect(caught).toBeInstanceOf(Error);
      for (const name of names) {
        expect((caught as Error).message).toMatch(name);
      }
    });

    test.each([
      { label: 'no access token', options: {} },
      {
        label: 'an extra allowed host',
        options: { allowedHosts: ['host.docker.internal'] },
      },
    ])(
      'gated OAuth mode with $label requires the HTTP token and calls the API with the token source value',
      async ({ options }) => {
        await entry.close();
        entry = await startEntry({
          ...options,
          httpToken: 'run-token',
          tokenSource: async () => 'oauth-token',
        });
        const seen = recordProjectListAuthorization();
        const post = (headers: Record<string, string>) =>
          fetch(entry.url, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/list',
            }),
          });

        const missing = await post({});
        expect(missing.status).toBe(401);
        expect(await missing.json()).toEqual({ error: 'missing bearer token' });

        const wrong = await post({ Authorization: 'Bearer oauth-token' });
        expect(wrong.status).toBe(401);
        expect(await wrong.json()).toEqual({ error: 'invalid bearer token' });

        const client = await connectWithHeaders({
          Authorization: 'Bearer run-token',
        });
        const result = await client.callTool({
          name: 'list_projects',
          arguments: {},
        });
        expect(result.isError, JSON.stringify(result)).not.toBe(true);
        expect(seen).toEqual(['Bearer oauth-token']);
      }
    );

    test('fixes features and skipped elicitations for every request', async () => {
      await entry.close();
      entry = await startEntry({
        features: ['account', 'branching'],
        skipElicitations: ['create_branch'],
      });
      const client = await connect(
        { pin: MODERN_PROTOCOL_VERSION },
        'read_only=false',
        { capabilities: { elicitation: { form: {} } } }
      );
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).not.toContain('execute_sql');
      expect(
        tools.find((tool) => tool.name === 'create_project')?.inputSchema
          .properties
      ).not.toHaveProperty('confirm_cost_id');
      expect(
        tools.find((tool) => tool.name === 'create_branch')?.inputSchema
          .required
      ).toContain('confirm_cost_id');

      for (const query of ['features=database', 'skip_elicitations=']) {
        const response = await fetch(`${entry.url}?${query}`, {
          method: 'POST',
          headers: { ...AUTH_HEADERS, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        expect(response.status).toBe(400);
        expect((await response.json()).error).toMatch(/is fixed at startup$/);
      }
    });
  });

  describe('OAuth mode', () => {
    /** Issues `oauth-token-<n>`, a new value on every call. */
    function rotatingTokenSource() {
      const issued: string[] = [];
      return {
        issued,
        tokenSource: async () => {
          const token = `oauth-token-${issued.length + 1}`;
          issued.push(token);
          return token;
        },
      };
    }

    test('signs in once at startup, before the server listens', async () => {
      const port = await bindAndReleasePort();
      const portFreeAtSignIn: boolean[] = [];
      await entry.close();
      entry = await startLocalHttpEntry({
        port,
        log: (line) => logLines.push(line),
        tokenSource: async () => {
          portFreeAtSignIn.push(
            await bindAndReleasePort(port).then(
              () => true,
              () => false
            )
          );
          return 'oauth-token';
        },
      });

      expect(portFreeAtSignIn).toEqual([true]);
    });

    test('a rejected sign-in rejects the start with the same error and leaves nothing listening', async () => {
      const port = await bindAndReleasePort();
      const signInError = new Error('sign-in failed');
      let started: LocalHttpEntry | undefined;
      let caught: unknown;
      try {
        started = await startLocalHttpEntry({
          port,
          tokenSource: async () => {
            throw signInError;
          },
        });
      } catch (error) {
        caught = error;
      } finally {
        // Close an unexpectedly successful startup so a failing assertion
        // cannot leave a listener behind.
        if (started) await started.close();
      }

      expect(caught).toBe(signInError);
      await bindAndReleasePort(port);
    });

    test.each<{
      label: string;
      options: Omit<LocalHttpEntryOptions, 'port' | 'tokenSource'>;
    }>([
      { label: 'an access token', options: { accessToken: ACCESS_TOKEN } },
      {
        label: 'an extra allowed host and no HTTP token',
        options: { allowedHosts: ['host.docker.internal'] },
      },
      {
        label: 'an unknown startup feature',
        options: { features: ['everything'] },
      },
      {
        label: 'a custom API URL and no secret URL template',
        options: { apiUrl: 'https://api.supabase.green.example.com' },
      },
    ])(
      'a start that fails a startup check with $label never signs in',
      async ({ options }) => {
        let signIns = 0;
        let started: LocalHttpEntry | undefined;
        let caught: unknown;
        try {
          started = await startLocalHttpEntry({
            port: 0,
            ...options,
            tokenSource: async () => {
              signIns++;
              return 'oauth-token';
            },
          });
        } catch (error) {
          caught = error;
        } finally {
          if (started) await started.close();
        }

        expect(caught).toBeInstanceOf(Error);
        expect(signIns).toBe(0);
      }
    );

    test('gated OAuth mode serves the right bearer with a browser Origin', async () => {
      await entry.close();
      entry = await startEntry({
        httpToken: 'run-token',
        tokenSource: async () => 'oauth-token',
      });

      const client = await connectWithHeaders({
        Authorization: 'Bearer run-token',
        origin: 'https://evil.example',
      });

      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toContain('list_projects');
    });

    test('a signed confirmation state stays valid when the API token changes between rounds', async () => {
      const { issued, tokenSource } = rotatingTokenSource();
      await entry.close();
      entry = await startEntry({ tokenSource });
      // The mock Management API knows one token. Accept any rotated OAuth
      // token and replay the call with the token the mock expects.
      mockServer.use(
        http.all(`${API_URL}/*`, async ({ request }) => {
          const authorization = request.headers.get('authorization') ?? '';
          if (!/^Bearer oauth-token-\d+$/.test(authorization)) return;
          const headers = new Headers(request.headers);
          headers.set('authorization', AUTH_HEADERS.Authorization);
          const hasBody = !['GET', 'HEAD'].includes(request.method);
          return fetch(
            new Request(request.url, {
              method: request.method,
              headers,
              body: hasBody ? await request.arrayBuffer() : undefined,
            })
          );
        })
      );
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
      cleanups.push(() => project.destroy());
      project.status = 'ACTIVE_HEALTHY';
      await project.db.exec('create table films (id int)');

      const transport = new StreamableHTTPClientTransport(
        new URL(
          `${entry.url}?features=database&read_only=false&project_ref=${project.id}`
        )
      );
      const client = new Client(
        { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
        {
          capabilities: { elicitation: { form: {} } },
          inputRequired: { autoFulfill: false },
          versionNegotiation: { mode: { pin: MODERN_PROTOCOL_VERSION } },
        }
      );
      await client.connect(transport);
      cleanups.push(() => client.close());

      const params = {
        name: 'execute_sql',
        arguments: { query: 'drop table films;' },
      };
      const first = (await client.request(
        { method: 'tools/call', params },
        { allowInputRequired: true }
      )) as CallToolResult | InputRequiredResult;
      if (!isInputRequiredResult(first)) {
        throw new Error('expected an input_required result');
      }
      expect(first.inputRequests?.confirm_destructive).toMatchObject({
        method: 'elicitation/create',
        params: { mode: 'form' },
      });
      const issuedByFirstRound = issued.length;

      const accepted = (await client.request(
        {
          method: 'tools/call',
          params: {
            ...params,
            requestState: first.requestState,
            inputResponses: {
              confirm_destructive: { action: 'accept', content: {} },
            },
          },
        },
        { allowInputRequired: true }
      )) as CallToolResult | InputRequiredResult;

      // The second round ran with a token the first round never saw.
      expect(issued.length).toBeGreaterThan(issuedByFirstRound);
      if (isInputRequiredResult(accepted)) {
        throw new Error(
          'expected accepted SQL to execute without re-prompting'
        );
      }
      expect(accepted.isError, JSON.stringify(accepted)).toBeFalsy();
      expect(
        (await project.db.query("select to_regclass('public.films') as name"))
          .rows
      ).toEqual([{ name: null }]);
    });

    test.each<{ label: string; later: () => Promise<string> }>([
      {
        label: 'rejects',
        later: async () => {
          throw new Error('refresh refused');
        },
      },
      { label: 'resolves to an empty string', later: async () => '' },
    ])(
      'answers 401 naming --oauth when the token source $label during a request',
      async ({ later }) => {
        let calls = 0;
        await entry.close();
        entry = await startEntry({
          // The first call is the startup sign-in.
          tokenSource: () =>
            calls++ === 0 ? Promise.resolve('oauth-token') : later(),
        });

        const response = await fetch(entry.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });

        expect(response.status).toBe(401);
        expect((await response.json()).error).toMatch(/--oauth/);
      }
    );

    test('E6: writes the error to stderr when the token source rejects during a request and still answers 401', async () => {
      let calls = 0;
      await entry.close();
      entry = await startEntry({
        // The first call is the startup sign-in.
        tokenSource: () =>
          calls++ === 0
            ? Promise.resolve('oauth-token')
            : Promise.reject(new Error('refresh exploded')),
      });
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const response = await fetch(entry.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });

        expect(response.status).toBe(401);
        expect((await response.json()).error).toContain('--oauth');
        const written = stderr.mock.calls
          .map((args) =>
            args
              .map((arg) => (arg instanceof Error ? arg.message : String(arg)))
              .join(' ')
          )
          .join('\n');
        expect(written).toContain('refresh exploded');
      } finally {
        stderr.mockRestore();
      }
    });
  });
});
