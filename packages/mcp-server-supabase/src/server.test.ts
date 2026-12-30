import {
  ACCESS_TOKEN,
  API_URL,
  CONTENT_API_URL,
  createOrganization,
  createProject,
  createProjectFixture,
  MCP_CLIENT_NAME,
  MCP_CLIENT_VERSION,
  mockContentApiSchemaLoadCount,
} from '../test/mocks.js';
import { createServerHarness } from '../test/server-harness.js';
import { isToolCallerError } from '@supabase/mcp-utils';
import { createSupabaseApiPlatform } from './platform/api-platform.js';
import type { SupabasePlatform } from './platform/types.js';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createSupabaseMcpServer, instructions } from './server.js';
import {
  supabaseMcpToolSchemas,
  viewOnlyToolSet,
} from './tools/tool-schemas.js';
import { stripIndent } from 'common-tags';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { globalRegistry, ZodError } from 'zod/v4';

const harness = createServerHarness();
const setup = harness.setup;

beforeEach(() => harness.reset());
afterEach(() => harness.close());

describe('init', () => {
  test('server returns instructions', async () => {
    const { client } = await setup();
    expect(client.getInstructions()).toBe(instructions);
  });
});

describe('tools', () => {
  test('invalid access token', async () => {
    const { callTool } = await setup({ accessToken: 'bad-token' });

    const listOrganizationsPromise = callTool({
      name: 'list_organizations',
      arguments: {},
    });

    await expect(listOrganizationsPromise).rejects.toThrow('Unauthorized.');
  });

  // We use snake_case because it aligns better with most MCP clients
  test('all tools follow snake_case naming convention', async () => {
    const { client } = await setup();

    const { tools } = await client.listTools();

    for (const tool of tools) {
      expect(tool.name, 'expected tool name to be snake_case').toMatch(
        /^[a-z0-9_]+$/
      );

      const parameterNames = Object.keys(tool.inputSchema.properties ?? {});
      for (const name of parameterNames) {
        expect(name, 'expected parameter to be snake_case').toMatch(
          /^[a-z0-9_]+$/
        );
      }
    }
  });

  test('all tools provide annotations', async () => {
    const { client } = await setup();

    const { tools } = await client.listTools();

    for (const tool of tools) {
      expect(tool.annotations, `${tool.name} tool`).toBeDefined();
      expect(tool.annotations!.title, `${tool.name} tool`).toBeDefined();
      expect(tool.annotations!.readOnlyHint, `${tool.name} tool`).toBeDefined();
      expect(
        tool.annotations!.destructiveHint,
        `${tool.name} tool`
      ).toBeDefined();
      expect(
        tool.annotations!.idempotentHint,
        `${tool.name} tool`
      ).toBeDefined();
      expect(
        tool.annotations!.openWorldHint,
        `${tool.name} tool`
      ).toBeDefined();
    }
  });

  test('all tools are included in supabaseMcpToolSchemas registry, including hidden tools', async () => {
    // Enable all features to ensure we check all possible tools
    const { client } = await setup({
      features: [
        'docs',
        'account',
        'database',
        'debugging',
        'development',
        'functions',
        'branching',
        'storage',
        'notebooks',
        'feedback',
      ],
    });

    const { tools } = await client.listTools();

    // Check that every tool from the MCP server exists in the registry
    for (const tool of tools) {
      expect(
        supabaseMcpToolSchemas,
        `Tool "${tool.name}" should be in supabaseMcpToolSchemas registry`
      ).toHaveProperty(tool.name);
    }

    // Also verify that the registry doesn't have unexpected extra entries
    // (tools that don't exist in the server). A registry entry is allowed to
    // be missing from tools/list if its tool def is marked `hidden` — it
    // stays in the registry for typed access while being delisted from live
    // discovery (see CONTRIBUTING.md's tool deprecation guidance) — or if
    // its visibility is capability-dependent rather than a static def
    // property, like get_logs (hidden only when the platform also offers
    // query_logs).
    const registryToolNames = Object.keys(supabaseMcpToolSchemas);
    const serverToolNames = tools.map((t) => t.name);
    // Registered only when secretCollection is configured; get_cost/confirm_cost hidden from form-capable clients
    // View-only tools are listed only for clients with MCP Apps.
    const conditionallyHiddenToolNames = new Set([
      'get_logs',
      'create_edge_function_secret',
      'get_cost',
      'confirm_cost',
      ...viewOnlyToolSet,
    ]);

    const extraToolsInRegistry = registryToolNames.filter(
      (name) => !serverToolNames.includes(name)
    );

    const unexpectedExtraTools = extraToolsInRegistry.filter(
      (name) =>
        !supabaseMcpToolSchemas[name as keyof typeof supabaseMcpToolSchemas]
          .hidden && !conditionallyHiddenToolNames.has(name)
    );

    expect(
      unexpectedExtraTools,
      'Registry should not contain tools that are not in the MCP server when all features are enabled, unless the tool is marked `hidden`'
    ).toEqual([]);
  });

  test('tool result content is valid JSON', async () => {
    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const { client } = await setup({ projectId: project.id });
    const resultUntyped = await client.callTool({
      name: 'list_tables',
      arguments: { schemas: ['public'] },
    });

    const result = resultUntyped;
    const firstContent = result.content.at(0);
    if (!firstContent) {
      throw new Error('Expected content in tool response');
    }
    if (firstContent.type !== 'text') {
      throw new Error('Expected text content in tool response');
    }
    const parsedContent = JSON.parse(firstContent.text);
    expect(parsedContent).toBeTypeOf('object');
  });

  test('read-only mode excludes write tools from tools/list', async () => {
    const { callTool, client } = await setup({
      readOnly: true,
      features: [
        'docs',
        'account',
        'database',
        'debugging',
        'development',
        'functions',
        'branching',
        'storage',
        'notebooks',
      ],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toContain('execute_sql');
    expect(toolNames).not.toContain('apply_migration');
    expect(toolNames).not.toContain('deploy_edge_function');
    expect(toolNames).not.toContain('create_branch');
    expect(toolNames).not.toContain('delete_branch');
    expect(toolNames).not.toContain('update_storage_config');

    expect(
      tools
        .filter((tool) => tool.annotations?.readOnlyHint === false)
        .map((tool) => tool.name)
    ).toEqual([]);

    const result = callTool({
      name: 'apply_migration',
      arguments: {
        project_id: 'test-project-ref',
        name: 'test-migration',
        query: 'create table test (id int)',
      },
    });

    await expect(result).rejects.toThrow(
      'Cannot apply migration in read-only mode.'
    );
  });
});

describe('feature groups', () => {
  test('account tools', async () => {
    const { client } = await setup({
      features: ['account'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual([
      'list_organizations',
      'get_organization',
      'list_projects',
      'get_project',
      'get_cost',
      'confirm_cost',
      'create_project',
      'pause_project',
      'restore_project',
    ]);
  });

  test('database tools', async () => {
    const { client } = await setup({
      features: ['database'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual([
      'list_tables',
      'list_extensions',
      'list_migrations',
      'apply_migration',
      'execute_sql',
    ]);
  });

  test('debugging tools hide get_logs in favor of query_logs when the platform supports it', async () => {
    const { client } = await setup({
      features: ['debugging'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual(['query_logs', 'get_issues', 'get_advisors']);
  });

  test('get_logs stays callable via tools/call even while hidden from tools/list', async () => {
    const { callTool } = await setup({
      features: ['debugging'],
    });

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const { result } = await callTool({
      name: 'get_logs',
      arguments: {
        project_id: project.id,
        service: 'api',
      },
    });

    expect(result).toContain('untrusted-data');
  });

  test('debugging tools show get_logs when the platform does not implement query_logs', async () => {
    const platform: SupabasePlatform = {
      debugging: {
        getLogs() {
          throw new Error('Not implemented');
        },
        getSecurityAdvisors() {
          throw new Error('Not implemented');
        },
        getPerformanceAdvisors() {
          throw new Error('Not implemented');
        },
      },
    };

    const { client } = await setup({ platform, features: ['debugging'] });
    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual(['get_logs', 'get_issues', 'get_advisors']);
  });

  test('query_logs advertises the ClickHouse dialect by default', async () => {
    const { client } = await setup({ features: ['debugging'] });

    const { tools } = await client.listTools();
    const queryLogs = tools.find((tool) => tool.name === 'query_logs');
    const sqlDescription = (queryLogs?.inputSchema.properties as any)?.sql
      ?.description as string | undefined;

    expect(queryLogs?.description).toContain('ClickHouse');
    expect(sqlDescription).toContain("log_attributes['<key>']");
  });

  test('query_logs advertises the BigQuery dialect when the platform declares it', async () => {
    const platform: SupabasePlatform = {
      debugging: {
        logsDialect: 'bigquery',
        getLogs() {
          throw new Error('Not implemented');
        },
        queryLogs() {
          throw new Error('Not implemented');
        },
        getSecurityAdvisors() {
          throw new Error('Not implemented');
        },
        getPerformanceAdvisors() {
          throw new Error('Not implemented');
        },
      },
    };

    const { client } = await setup({ platform, features: ['debugging'] });

    const { tools } = await client.listTools();
    const queryLogs = tools.find((tool) => tool.name === 'query_logs');
    const sqlDescription = (queryLogs?.inputSchema.properties as any)?.sql
      ?.description as string | undefined;

    expect(queryLogs?.description).toContain('BigQuery');
    expect(queryLogs?.description).not.toContain('ClickHouse');
    expect(sqlDescription).toContain('unnest(metadata)');
    expect(sqlDescription).not.toContain('log_attributes');
    // Self-hosted BigQuery (Logflare) does not serve these sources, so the hint
    // must not advertise them (see apps/studio/lib/api/self-hosted/logs.ts).
    expect(sqlDescription).not.toContain('function_logs');
    expect(sqlDescription).not.toContain('workflow_run_logs');
  });

  test('query_logs falls back to the ClickHouse dialect when logsDialect is unset', async () => {
    const platform: SupabasePlatform = {
      debugging: {
        getLogs() {
          throw new Error('Not implemented');
        },
        queryLogs() {
          throw new Error('Not implemented');
        },
        getSecurityAdvisors() {
          throw new Error('Not implemented');
        },
        getPerformanceAdvisors() {
          throw new Error('Not implemented');
        },
      },
    };

    const { client } = await setup({ platform, features: ['debugging'] });

    const { tools } = await client.listTools();
    const queryLogs = tools.find((tool) => tool.name === 'query_logs');
    const sqlDescription = (queryLogs?.inputSchema.properties as any)?.sql
      ?.description as string | undefined;

    expect(queryLogs?.description).toContain('ClickHouse');
    expect(sqlDescription).toContain("log_attributes['<key>']");
  });

  test('development tools', async () => {
    const { client } = await setup({
      features: ['development'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual([
      'get_project_url',
      'get_publishable_keys',
      'generate_typescript_types',
    ]);
  });

  test('docs tools', async () => {
    const { client } = await setup({
      features: ['docs'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual(['search_docs']);
  });

  test('functions tools', async () => {
    const { client } = await setup({
      features: ['functions'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual([
      'list_edge_functions',
      'get_edge_function',
      'deploy_edge_function',
    ]);
  });

  test('branching tools', async () => {
    const { client } = await setup({
      features: ['branching'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual([
      'create_branch',
      'list_branches',
      'delete_branch',
      'merge_branch',
      'reset_branch',
      'rebase_branch',
    ]);
  });

  test('storage tools', async () => {
    const { client } = await setup({
      features: ['storage'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual([
      'list_storage_buckets',
      'get_storage_config',
      'update_storage_config',
    ]);
  });

  test('notebooks tools', async () => {
    const { client } = await setup({
      features: ['notebooks'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual([
      'create_notebook',
      'list_notebooks',
      'get_notebook',
      'run_notebook',
      'delete_notebook',
    ]);
  });

  test('platforms without notebook creation keep their existing notebook tools', async () => {
    const { client } = await setup({
      features: ['notebooks'],
      platform: {
        notebooks: {
          listNotebooks: vi.fn(),
          getNotebook: vi.fn(),
          deleteNotebook: vi.fn(),
        },
      },
    });
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      'list_notebooks',
      'get_notebook',
      'delete_notebook',
    ]);
  });

  test('notebook tools are enabled by default when the platform supports them', async () => {
    const listDefaultToolNames = async (platform?: SupabasePlatform) => {
      const { client } = await setup({ platform });
      return (await client.listTools()).tools.map((tool) => tool.name);
    };
    const { notebooks: _, ...platformWithoutNotebooks } =
      createSupabaseApiPlatform({ accessToken: ACCESS_TOKEN, apiUrl: API_URL });
    const notebookTools = [
      'create_notebook',
      'list_notebooks',
      'get_notebook',
      'run_notebook',
      'delete_notebook',
    ];

    expect(await listDefaultToolNames()).toEqual(
      expect.arrayContaining(notebookTools)
    );
    const toolsWithoutAdapter = await listDefaultToolNames(
      platformWithoutNotebooks
    );
    for (const name of notebookTools) {
      expect(toolsWithoutAdapter).not.toContain(name);
    }
  });

  test('feedback tools', async () => {
    const { client } = await setup({
      features: ['feedback'],
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual(['submit_feedback', 'delete_feedback']);
  });

  test('submit_feedback advertises the feedback length limit', async () => {
    const { client } = await setup({ features: ['feedback'] });

    const { tools } = await client.listTools();
    const submitFeedback = tools.find(({ name }) => name === 'submit_feedback');

    expect(submitFeedback?.description).toContain('1000 characters');
    expect(submitFeedback?.inputSchema.properties?.feedback).toMatchObject({
      maxLength: 1000,
      description: expect.stringContaining('1000 characters'),
    });
  });

  test('feedback tools treat a null project_id as omitted', async () => {
    const feedback = {
      submit: vi.fn().mockResolvedValue({ deleteToken: 'tok' }),
      delete: vi.fn().mockResolvedValue({ deleted: true }),
    };
    const { callTool } = await setup({
      platform: { feedback },
      features: ['feedback'],
    });

    await expect(
      callTool({
        name: 'submit_feedback',
        arguments: { feedback: 'hi', project_id: null },
      })
    ).resolves.toEqual({ delete_token: 'tok' });
    await expect(
      callTool({
        name: 'delete_feedback',
        arguments: {
          delete_token: '5d6d3b3e-4b2f-4a52-9b77-0f0e6a4f6a11',
          project_id: null,
        },
      })
    ).resolves.toEqual({ deleted: true });
    expect(feedback.submit.mock.calls[0]![0].projectId).toBeUndefined();
    expect(feedback.delete.mock.calls[0]![0].projectId).toBeUndefined();
  });

  // An empty project_ref is stored but never matches a delete header.
  test('feedback tools reject an empty project_id', async () => {
    const feedback = {
      submit: vi.fn().mockResolvedValue({ deleteToken: 'tok' }),
      delete: vi.fn().mockResolvedValue({ deleted: true }),
    };
    const { callTool } = await setup({
      platform: { feedback },
      features: ['feedback'],
    });

    await expect(
      callTool({
        name: 'submit_feedback',
        arguments: { feedback: 'hi', project_id: '' },
      })
    ).rejects.toThrow('project_id');
    await expect(
      callTool({
        name: 'delete_feedback',
        arguments: {
          delete_token: '5d6d3b3e-4b2f-4a52-9b77-0f0e6a4f6a11',
          project_id: '',
        },
      })
    ).rejects.toThrow('project_id');
    expect(feedback.submit).not.toHaveBeenCalled();
    expect(feedback.delete).not.toHaveBeenCalled();
  });

  test('submit_feedback passes the request client info', async () => {
    const submit = vi.fn().mockResolvedValue({ deleteToken: 'tok' });
    const { client } = await harness.setupModern({
      platform: { feedback: { submit, delete: vi.fn() } },
      features: ['feedback'],
    });

    await client.callTool({
      name: 'submit_feedback',
      arguments: { feedback: 'hi' },
    });

    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        clientInfo: { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
      })
    );
  });

  test('submit_feedback prefers the handshake over the host client info', async () => {
    const submit = vi.fn().mockResolvedValue({ deleteToken: 'tok' });
    const { callTool } = await setup({
      platform: { feedback: { submit, delete: vi.fn() } },
      features: ['feedback'],
      clientInfo: { name: 'host', version: '0.0.1' },
    });

    await callTool({ name: 'submit_feedback', arguments: { feedback: 'hi' } });

    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        clientInfo: { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
      })
    );
  });

  test('submit_feedback falls back to the host client info', async () => {
    const submit = vi.fn().mockResolvedValue({ deleteToken: 'tok' });
    const handler = createMcpHandler(
      () =>
        createSupabaseMcpServer({
          platform: { feedback: { submit, delete: vi.fn() } },
          features: ['feedback'],
          clientInfo: { name: 'host', version: '0.0.1' },
        }),
      { legacy: 'stateless' }
    );

    // A stateless legacy follow-up request, with no initialize and no _meta
    await handler.fetch(
      new Request('https://mcp.test', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'submit_feedback', arguments: { feedback: 'hi' } },
        }),
      })
    );
    await handler.close();

    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        clientInfo: { name: 'host', version: '0.0.1' },
      })
    );
  });

  test('feedback tools refuse direct calls in read-only mode', async () => {
    const feedback = {
      submit: vi.fn().mockResolvedValue({ deleteToken: 'tok' }),
      delete: vi.fn().mockResolvedValue({ deleted: true }),
    };
    const { callTool } = await setup({
      platform: { feedback },
      features: ['feedback'],
      readOnly: true,
    });

    await expect(
      callTool({ name: 'submit_feedback', arguments: { feedback: 'hi' } })
    ).rejects.toThrow('Cannot submit feedback in read-only mode.');
    await expect(
      callTool({
        name: 'delete_feedback',
        arguments: { delete_token: '5d6d3b3e-4b2f-4a52-9b77-0f0e6a4f6a11' },
      })
    ).rejects.toThrow('Cannot delete feedback in read-only mode.');
    expect(feedback.submit).not.toHaveBeenCalled();
    expect(feedback.delete).not.toHaveBeenCalled();
  });

  test('onToolCall receives branded read-only denials and unbranded backend failures', async () => {
    const errors: unknown[] = [];
    const feedback = {
      submit: vi.fn().mockRejectedValue(new Error('upstream down')),
      delete: vi.fn(),
    };
    const onToolCall: NonNullable<Parameters<typeof setup>[0]>['onToolCall'] = (
      details
    ) => {
      if (!details.success) errors.push(details.error);
    };

    const readOnly = await setup({
      platform: { feedback },
      features: ['feedback'],
      readOnly: true,
      onToolCall,
    });
    await expect(
      readOnly.callTool({
        name: 'submit_feedback',
        arguments: { feedback: 'hi' },
      })
    ).rejects.toThrow('Cannot submit feedback in read-only mode.');

    const writable = await setup({
      platform: { feedback },
      features: ['feedback'],
      onToolCall,
    });
    await expect(
      writable.callTool({
        name: 'submit_feedback',
        arguments: { feedback: 'hi' },
      })
    ).rejects.toThrow('upstream down');

    expect(errors.map(isToolCallerError)).toEqual([true, false]);
  });

  test('argument and unknown-tool failures reach onToolCall as caller errors and keep their client result', async () => {
    const failures: Array<{
      name: string;
      arguments: unknown;
      error: unknown;
    }> = [];
    const { client } = await setup({
      onToolCall: (details) => {
        if (!details.success) {
          failures.push({
            name: details.name,
            arguments: details.arguments,
            error: details.error,
          });
        }
      },
    });

    const parseResult = await client.callTool({
      name: 'list_organizations',
      arguments: { extra: true },
    });
    const unknownToolResult = await client.callTool({
      name: 'no_such_tool',
      arguments: { foo: 'bar' },
    });

    // zod's issue for `.strict()` rejecting the extra key, as JSON text.
    const extraKeyIssue = 'Unrecognized key: \\"extra\\"';
    expect(failures).toMatchObject([
      {
        name: 'list_organizations',
        arguments: { extra: true },
        error: {
          name: 'ToolCallerError',
          message: expect.stringContaining(extraKeyIssue),
          cause: expect.any(ZodError),
        },
      },
      {
        name: 'no_such_tool',
        arguments: { foo: 'bar' },
        error: { name: 'ToolCallerError', message: 'tool not found' },
      },
    ]);
    expect(failures[1]?.error).not.toHaveProperty('cause');

    const clientErrors = [parseResult, unknownToolResult].map((result) => {
      const content = result.content.at(0);
      return {
        isError: result.isError,
        error:
          content?.type === 'text' ? JSON.parse(content.text).error : content,
      };
    });
    expect(clientErrors).toMatchObject([
      {
        isError: true,
        error: {
          name: 'ZodError',
          message: expect.stringContaining(extraKeyIssue),
        },
      },
      { isError: true, error: { name: 'Error', message: 'tool not found' } },
    ]);
  });

  test('feedback tools are hidden in read-only mode', async () => {
    const { client } = await setup({
      features: ['feedback'],
      readOnly: true,
    });

    const { tools } = await client.listTools();

    expect(tools).toEqual([]);
  });

  test('feedback group needs the feedback platform operation', async () => {
    const setupPromise = setup({
      platform: {},
      features: ['feedback'],
    });

    await expect(setupPromise).rejects.toThrow(
      "This platform does not support the 'feedback' feature group"
    );
  });

  test('invalid group fails', async () => {
    const setupPromise = setup({
      features: ['my-invalid-group'],
    });

    await expect(setupPromise).rejects.toThrow('Invalid input');
  });

  test('duplicate group behaves like single group', async () => {
    const { client: duplicateClient } = await setup({
      features: ['account', 'account'],
    });

    const { tools } = await duplicateClient.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual([
      'list_organizations',
      'get_organization',
      'list_projects',
      'get_project',
      'get_cost',
      'confirm_cost',
      'create_project',
      'pause_project',
      'restore_project',
    ]);
  });

  test('tools filtered to available platform operations', async () => {
    const platform: SupabasePlatform = {
      database: {
        executeSql() {
          throw new Error('Not implemented');
        },
        listMigrations() {
          throw new Error('Not implemented');
        },
        applyMigration() {
          throw new Error('Not implemented');
        },
      },
    };

    const { client } = await setup({ platform });
    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual([
      'search_docs',
      'list_tables',
      'list_extensions',
      'list_migrations',
      'apply_migration',
      'execute_sql',
    ]);
  });

  test('unimplemented feature group produces custom error message', async () => {
    const platform: SupabasePlatform = {
      database: {
        executeSql() {
          throw new Error('Not implemented');
        },
        listMigrations() {
          throw new Error('Not implemented');
        },
        applyMigration() {
          throw new Error('Not implemented');
        },
      },
    };

    const setupPromise = setup({ platform, features: ['account'] });

    await expect(setupPromise).rejects.toThrow(
      "This platform does not support the 'account' feature group"
    );
  });
});

describe('project scoped tools', () => {
  test('no account level tools should exist', async () => {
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

    const { client } = await setup({ projectId: project.id });

    const result = await client.listTools();

    const accountLevelToolNames = [
      'list_organizations',
      'get_organization',
      'list_projects',
      'get_project',
      'get_cost',
      'confirm_cost',
      'create_project',
      'pause_project',
      'restore_project',
    ];

    const toolNames = result.tools.map((tool) => tool.name);

    for (const accountLevelToolName of accountLevelToolNames) {
      expect(
        toolNames,
        `tool ${accountLevelToolName} should not be available in project scope`
      ).not.toContain(accountLevelToolName);
    }
  });

  test('no tool should accept a project_id', async () => {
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

    const { client } = await setup({ projectId: project.id });

    const result = await client.listTools();

    expect(result.tools).toBeDefined();
    expect(Array.isArray(result.tools)).toBe(true);

    for (const tool of result.tools) {
      const schemaProperties = tool.inputSchema.properties ?? {};
      expect(
        'project_id' in schemaProperties,
        `tool ${tool.name} should not accept a project_id`
      ).toBe(false);
    }
  });

  test('invalid project ID should throw an error', async () => {
    const { callTool } = await setup({ projectId: 'invalid-project-id' });

    const listTablesPromise = callTool({
      name: 'list_tables',
      arguments: {
        schemas: ['public'],
      },
    });

    await expect(listTablesPromise).rejects.toThrow('Project not found');
  });

  test('passing project_id to a tool should throw an error', async () => {
    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const { callTool } = await setup({ projectId: project.id });

    const listTablesPromise = callTool({
      name: 'list_tables',
      arguments: {
        project_id: 'my-project-id',
        schemas: ['public'],
      },
    });

    await expect(listTablesPromise).rejects.toThrow('Unrecognized key');
  });

  test('listing tables implicitly uses the scoped project_id', async () => {
    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db
      .sql`create table test (id integer generated always as identity primary key)`;

    const { callTool } = await setup({ projectId: project.id });

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        schemas: ['public'],
        verbose: true,
      },
    });

    expect(result.tables).toEqual([
      expect.objectContaining({
        name: 'public.test',
        columns: [
          expect.objectContaining({
            name: 'id',
            options: expect.arrayContaining(['identity']),
          }),
        ],
      }),
    ]);
  });

  test('an empty project ID scopes to no project, like the account tools assume', async () => {
    const { project } = await createProjectFixture();

    await project.db.sql`create table test (id integer primary key)`;

    // The account tools are listed, so a ref from list_projects must be usable.
    const { callTool } = await setup({ projectId: '' });

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
      },
    });

    expect(result.tables).toEqual([
      expect.objectContaining({ name: 'public.test' }),
    ]);
  });
});

describe('docs tools', () => {
  test('gets content', async () => {
    const { callTool } = await setup();
    const query = stripIndent`
      query ContentQuery {
        searchDocs(query: "typescript") {
          nodes {
            title
            href
          }
        }
      }
    `;

    const result = await callTool({
      name: 'search_docs',
      arguments: {
        graphql_query: query,
      },
    });

    expect(result).toEqual({ result: { dummy: true } });
  });

  test('lists and calls search_docs without fetching a GraphQL schema', async () => {
    const { client, callTool } = await setup();
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === 'search_docs')?.description).toContain(
      'path'
    );
    await callTool({
      name: 'search_docs',
      arguments: {
        graphql_query: '{ searchDocs(query: "test") { nodes { title } } }',
      },
    });
    expect(mockContentApiSchemaLoadCount.value).toBe(0);
  });

  test('searches first and fetches only the selected guide', async () => {
    const { callTool } = await setup();
    const docs = 'https://supabase.com/docs/';
    const path = 'guides/platform/upgrading';
    const markdown = '# Upgrading';
    const read = vi.fn(() =>
      HttpResponse.text(markdown, {
        headers: { 'Content-Type': 'text/markdown' },
      })
    );
    harness.mockServer?.use(
      http.get(CONTENT_API_URL, () => HttpResponse.error()),
      http.get('https://supabase.com/kb/api/search', () =>
        HttpResponse.error()
      ),
      http.get(docs + 'api/search_v2', ({ request }) => {
        expect(request.headers.get('user-agent')).toMatch(
          /^supabase-mcp\/.*\(/
        );
        const params = new URL(request.url).searchParams;
        expect(Object.fromEntries(params)).toEqual({
          q: 'upgrade & migrate',
          limit: '3',
        });
        return HttpResponse.json([
          {
            slug: path,
            page_title: 'Upgrading',
            heading: 'Upgrade pre-requisites',
            excerpt: 'omit me',
          },
          {
            slug: '//other.example',
            page_title: 'Unexpected URL',
          },
          {
            slug: 'reference/cli/db-push',
            page_title: 'db push',
            heading: 'db push',
          },
        ]);
      }),
      http.get(docs + path + '.md', read)
    );
    const result = await callTool({
      name: 'search_docs',
      arguments: { query: 'upgrade & migrate' },
    });
    expect(result).toEqual({
      result: {
        docs: [
          {
            title: 'Upgrading',
            heading: 'Upgrade pre-requisites',
            path,
            href: docs + path,
          },
          { title: 'db push', href: docs + 'reference/cli/db-push' },
        ],
        kb: [],
      },
    });
    expect(read).not.toHaveBeenCalled();
    expect(
      await callTool({ name: 'search_docs', arguments: { path } })
    ).toEqual({ result: markdown });
  });

  test('returns Docs matches when KB search stalls', async () => {
    const { callTool } = await setup();
    harness.mockServer?.use(
      http.get('https://supabase.com/docs/api/search_v2', () =>
        HttpResponse.json([{ slug: 'guides/auth', page_title: 'Auth' }])
      ),
      http.get('https://supabase.com/kb/api/search', async ({ request }) => {
        await new Promise<void>((resolve) => {
          request.signal.addEventListener('abort', () => resolve(), {
            once: true,
          });
        });
        return HttpResponse.error();
      })
    );
    expect(
      await callTool({ name: 'search_docs', arguments: { query: 'auth' } })
    ).toEqual({
      result: { docs: [expect.objectContaining({ title: 'Auth' })], kb: [] },
    });
  }, 2000);

  test('limits each source separately and reads a KB article as Markdown', async () => {
    const { callTool } = await setup();
    const path = 'kb/troubleshooting/example';
    const href = 'https://supabase.com/' + path;
    harness.mockServer?.use(
      http.get('https://supabase.com/docs/api/search_v2', () =>
        HttpResponse.json([
          { slug: 'guides/auth', page_title: 'Auth' },
          { slug: 'guides/storage', page_title: 'Storage' },
        ])
      ),
      http.get('https://supabase.com/kb/api/search', ({ request }) => {
        expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual({
          q: 'auth',
          limit: '1',
        });
        return HttpResponse.json([
          { title: 'Off-site', href: 'https://other.example/kb/example' },
          { title: 'Example', href },
          { title: 'More', href: href + '-more' },
        ]);
      }),
      http.get(
        'https://supabase.com/kb/markdown/troubleshooting/example.md',
        () =>
          HttpResponse.text('# Example', {
            headers: { 'Content-Type': 'text/markdown' },
          })
      )
    );
    expect(
      await callTool({
        name: 'search_docs',
        arguments: { query: 'auth', limit: 1 },
      })
    ).toEqual({
      result: {
        docs: [expect.objectContaining({ title: 'Auth' })],
        kb: [{ title: 'Example', href, path }],
      },
    });
    expect(
      await callTool({ name: 'search_docs', arguments: { path } })
    ).toEqual({ result: '# Example' });
  });

  test('reports a missing search endpoint as a service error', async () => {
    const { callTool } = await setup();
    harness.mockServer?.use(
      http.get('https://supabase.com/kb/api/search', () =>
        HttpResponse.json([])
      ),
      http.get(
        'https://supabase.com/docs/api/search_v2',
        () => new HttpResponse(null, { status: 404 })
      )
    );
    await expect(
      callTool({ name: 'search_docs', arguments: { query: 'auth' } })
    ).rejects.toThrow(/Could not load/);
  });

  test('returns the selected SDK method without the navigation', async () => {
    const { callTool } = await setup();
    const path = 'reference/javascript/select';
    const method = '<h1>select</h1><pre>select()</pre>';
    harness.mockServer?.use(
      http.get('https://supabase.com/docs/' + path, ({ request }) => {
        expect(request.headers.get('user-agent')).toContain('Bot');
        return HttpResponse.html(
          '<html><body><nav>All methods</nav>' + method + '</body></html>'
        );
      })
    );
    expect(
      await callTool({ name: 'search_docs', arguments: { path } })
    ).toEqual({ result: method });
  });

  test.each([
    [
      'a normal browser page',
      () => HttpResponse.html('<body><h1>All methods</h1></body>'),
      /Unexpected SDK/,
    ],
    [
      'an oversized page',
      () => HttpResponse.html('x'.repeat(1_000_001)),
      /too large/,
    ],
    [
      'a moved method',
      () => HttpResponse.redirect('https://other.example/'),
      /Page not found/,
    ],
    [
      'an unknown method',
      () => new HttpResponse(null, { status: 404 }),
      /Page not found/,
    ],
    [
      'an upstream error',
      () => HttpResponse.text('internal failure', { status: 500 }),
      /Could not load/,
    ],
  ])('rejects %s for SDK reads', async (_, response, message) => {
    const { callTool } = await setup();
    const path = 'reference/javascript/select';
    harness.mockServer?.use(
      http.get('https://supabase.com/docs/' + path, response)
    );
    await expect(
      callTool({ name: 'search_docs', arguments: { path } })
    ).rejects.toThrow(message);
  });

  test.each([
    {},
    { query: 'test', path: 'guides/auth' },
    { query: 'test', graphql_query: '{}' },
    { path: 'guides/auth', limit: 1 },
    { path: 'guides/../api/graphql' },
    { path: 'https://other.example' },
    { path: 'reference/javascript/%2e%2e' },
  ])('rejects invalid docs input %j', async (args) => {
    const { callTool } = await setup();
    await expect(
      callTool({ name: 'search_docs', arguments: args })
    ).rejects.toThrow(/Provide either|Use a path/);
  });
});

describe('zod registry', () => {
  // Zod schemas with `.describe()` auto-register in the global registry. If schemas are defined
  // inside functions (rather than at module level), new instances register on every call,
  // causing unbounded memory growth.
  test('creating multiple servers does not cause unbounded registry growth', async () => {
    const { client } = await setup();
    await client.listTools();

    const addSpy = vi.spyOn(globalRegistry, 'add');

    try {
      for (let i = 0; i < 9; i++) {
        const { client } = await setup();
        await client.listTools();
      }

      const registryAdditions = addSpy.mock.calls.length;
      expect(registryAdditions).toBe(0);
    } finally {
      addSpy.mockRestore();
    }
  });
});
