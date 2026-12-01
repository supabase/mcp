import { Client } from '@modelcontextprotocol/client';
import type { CallToolRequestParams } from '@modelcontextprotocol/client';
import {
  ProtocolError,
  ProtocolErrorCode,
  type Server,
} from '@modelcontextprotocol/server';
import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod/v4';

import {
  createMcpServer,
  resource,
  resources,
  resourceTemplate,
  tool,
} from './server.js';
import { ToolCallerError } from './errors.js';
import { StreamTransport } from './stream-transport.js';

export const MCP_CLIENT_NAME = 'test-client';
export const MCP_CLIENT_VERSION = '0.1.0';

type SetupOptions = {
  server: Server;
};

/**
 * Sets up an MCP client and server for testing.
 */
async function setup(options: SetupOptions) {
  const { server } = options;
  const clientTransport = new StreamTransport();
  const serverTransport = new StreamTransport();

  clientTransport.readable.pipeTo(serverTransport.writable);
  serverTransport.readable.pipeTo(clientTransport.writable);

  const client = new Client(
    {
      name: MCP_CLIENT_NAME,
      version: MCP_CLIENT_VERSION,
    },
    {
      capabilities: {},
    }
  );

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  /**
   * Calls a tool with the given parameters.
   *
   * Wrapper around the `client.callTool` method to handle the response and errors.
   */
  async function callTool(params: CallToolRequestParams) {
    const output = await client.callTool(params);
    const { content } = output;
    const [textContent] = content;

    if (!textContent) {
      return undefined;
    }

    if (textContent.type !== 'text') {
      throw new Error('tool result content is not text');
    }

    if (textContent.text === '') {
      throw new Error('tool result content is empty');
    }

    const result = JSON.parse(textContent.text);

    if (output.isError) {
      throw new Error(result.error.message);
    }

    return result;
  }

  return { client, clientTransport, callTool, server, serverTransport };
}

describe('tools', () => {
  test('parameter set to default value when omitted by caller', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      tools: {
        search: tool({
          description: 'Search text',
          parameters: z.object({
            query: z.string(),
            caseSensitive: z.boolean().default(false),
          }),
          outputSchema: z.object({
            query: z.string(),
            caseSensitive: z.boolean(),
          }),
          execute: async (args) => {
            return args;
          },
        }),
      },
    });

    const { callTool } = await setup({ server });

    // Call the tool without the optional parameter
    const result = await callTool({
      name: 'search',
      arguments: {
        query: 'hello',
      },
    });

    expect(result).toEqual({
      query: 'hello',
      caseSensitive: false,
    });
  });

  test('tool callback is called for success and errors', async () => {
    const onToolCall = vi.fn();

    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      onToolCall,
      tools: {
        good_tool: tool({
          description: 'A tool that always succeeds',
          annotations: {
            title: 'Good tool',
            readOnlyHint: true,
          },
          parameters: z.object({ foo: z.string() }),
          outputSchema: z.object({ value: z.string() }),
          execute: async ({ foo }) => {
            return { value: foo };
          },
        }),
        bad_tool: tool({
          description: 'A tool that always fails',
          annotations: {
            title: 'Bad tool',
            readOnlyHint: true,
          },
          parameters: z.object({ foo: z.string() }),
          outputSchema: z.object({ value: z.string() }),
          execute: async ({ foo }) => {
            throw new Error('Failure: ' + foo);
          },
        }),
      },
    });

    const { callTool } = await setup({ server });

    const goodToolPromise = callTool({
      name: 'good_tool',
      arguments: { foo: 'bar' },
    });

    await expect(goodToolPromise).resolves.toEqual({ value: 'bar' });
    expect(onToolCall).toHaveBeenCalledTimes(1);
    expect(onToolCall).toHaveBeenLastCalledWith({
      name: 'good_tool',
      arguments: { foo: 'bar' },
      annotations: {
        title: 'Good tool',
        readOnlyHint: true,
      },
      success: true,
      data: { value: 'bar' },
    });

    const badToolPromise = callTool({
      name: 'bad_tool',
      arguments: { foo: 'bar' },
    });

    await expect(badToolPromise).rejects.toThrow('Failure: bar');
    expect(onToolCall).toHaveBeenCalledTimes(2);
    expect(onToolCall).toHaveBeenLastCalledWith({
      name: 'bad_tool',
      arguments: { foo: 'bar' },
      annotations: {
        title: 'Bad tool',
        readOnlyHint: true,
      },
      success: false,
      error: expect.any(Error),
    });
  });

  test("tool callback error doesn't fail the tool call", async () => {
    const onToolCall = vi.fn(() => {
      throw new Error('Tool callback failed');
    });

    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      onToolCall,
      tools: {
        good_tool: tool({
          description: 'A tool that always succeeds',
          annotations: {
            title: 'Good tool',
            readOnlyHint: true,
          },
          parameters: z.object({ foo: z.string() }),
          outputSchema: z.object({ value: z.string() }),
          execute: async ({ foo }) => {
            return { value: foo };
          },
        }),
      },
    });

    const { callTool } = await setup({ server });

    const goodToolPromise = callTool({
      name: 'good_tool',
      arguments: { foo: 'bar' },
    });

    await expect(goodToolPromise).resolves.toEqual({ value: 'bar' });
    expect(onToolCall.mock.results[0]?.type).toBe('throw');
  });

  test('hidden tool is excluded from tools/list but still callable via tools/call', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      tools: {
        visible_tool: tool({
          description: 'A visible tool',
          parameters: z.object({ foo: z.string() }),
          outputSchema: z.object({ value: z.string() }),
          execute: async ({ foo }) => {
            return { value: foo };
          },
        }),
        hidden_tool: tool({
          description: 'A hidden tool',
          hidden: true,
          parameters: z.object({ foo: z.string() }),
          outputSchema: z.object({ value: z.string() }),
          execute: async ({ foo }) => {
            return { value: foo };
          },
        }),
      },
    });

    const { client, callTool } = await setup({ server });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toEqual(['visible_tool']);
    expect(toolNames).not.toContain('hidden_tool');

    const result = await callTool({
      name: 'hidden_tool',
      arguments: { foo: 'bar' },
    });

    expect(result).toEqual({ value: 'bar' });
  });

  test('tools use draft-07 JSON Schema', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      tools: {
        tool: tool({
          description: 'A tool that always succeeds',
          annotations: {
            title: 'Good tool',
            readOnlyHint: true,
          },
          parameters: z.object({ foo: z.string() }),
          outputSchema: z.object({ message: z.string() }),
          execute: async ({ foo }) => {
            return { message: foo };
          },
        }),
      },
    });

    const { client } = await setup({ server });

    const { tools } = await client.listTools();

    for (const tool of tools) {
      expect(tool.inputSchema['$schema']).toBe(
        'http://json-schema.org/draft-07/schema#'
      );
    }
  });

  test('tool result shaped like ordinary data with a content array is JSON-wrapped, not passed through raw', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      tools: {
        report: tool({
          description:
            'Returns business data that happens to have a content field',
          parameters: z.object({}),
          outputSchema: z.object({
            title: z.string(),
            content: z.array(z.object({ label: z.string() })),
          }),
          execute: async () => {
            return {
              title: 'Report',
              content: [{ label: 'first' }, { label: 'second' }],
            };
          },
        }),
      },
    });

    const { callTool } = await setup({ server });

    const result = await callTool({
      name: 'report',
      arguments: {},
    });

    expect(result).toEqual({
      title: 'Report',
      content: [{ label: 'first' }, { label: 'second' }],
    });
  });

  test('tool _meta is passed through in tools/list', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      tools: {
        with_meta: tool({
          description: 'A tool with _meta',
          parameters: z.object({}),
          outputSchema: z.object({}),
          _meta: { ui: { resourceUri: 'ui://test/view' } },
          execute: async () => ({}),
        }),
        without_meta: tool({
          description: 'A tool without _meta',
          parameters: z.object({}),
          outputSchema: z.object({}),
          execute: async () => ({}),
        }),
      },
    });

    const { client } = await setup({ server });

    const { tools } = await client.listTools();
    const withMeta = tools.find((tool) => tool.name === 'with_meta');
    const withoutMeta = tools.find((tool) => tool.name === 'without_meta');

    expect(withMeta?._meta).toEqual({
      ui: { resourceUri: 'ui://test/view' },
    });
    expect(withoutMeta?._meta).toBeUndefined();
  });

  test('tool resultMeta is attached to results without changing onToolCall data', async () => {
    const calls: unknown[] = [];
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      onToolCall: (details) => calls.push(details),
      tools: {
        plain: tool({
          description: 'Returns plain data',
          parameters: z.object({}),
          outputSchema: z.object({ ok: z.boolean() }),
          resultMeta: { 'example.com/a': '1' },
          execute: async () => ({ ok: true }),
        }),
        raw: tool({
          description: 'Returns a CallToolResult with its own _meta',
          parameters: z.object({}),
          outputSchema: z.object({}),
          resultMeta: { 'example.com/a': '1', 'example.com/b': 'from-tool' },
          execute: async () => ({
            content: [{ type: 'text' as const, text: 'hi' }],
            _meta: { 'example.com/b': 'from-result' },
          }),
        }),
      },
    });

    const { client } = await setup({ server });

    const plainResult = await client.callTool({ name: 'plain', arguments: {} });
    expect(plainResult._meta).toEqual({ 'example.com/a': '1' });
    expect(calls[0]).toMatchObject({
      name: 'plain',
      success: true,
      data: { ok: true },
    });

    const rawResult = await client.callTool({ name: 'raw', arguments: {} });
    expect(rawResult._meta).toEqual({
      'example.com/a': '1',
      'example.com/b': 'from-result',
    });
  });

  test("error results carry a caller error's code and no other error's", async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      tools: {
        coded: tool({
          description: 'Fails with a coded caller error',
          parameters: z.object({}),
          outputSchema: z.object({}),
          execute: async () => {
            throw new ToolCallerError('Bad cursor', { code: 'invalid_cursor' });
          },
        }),
        uncoded: tool({
          description: 'Fails with an uncoded caller error',
          parameters: z.object({}),
          outputSchema: z.object({}),
          execute: async () => {
            throw new ToolCallerError('Bad input');
          },
        }),
        internal: tool({
          description: 'Fails with an error that has its own code field',
          parameters: z.object({}),
          outputSchema: z.object({}),
          execute: async () => {
            throw Object.assign(new Error('Connection refused'), {
              code: 'ECONNREFUSED',
            });
          },
        }),
      },
    });

    const { client } = await setup({ server });
    const errorOf = async (name: string) => {
      const result = await client.callTool({ name, arguments: {} });
      expect(result.isError).toBe(true);
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('expected text content');
      return JSON.parse(content.text).error;
    };

    expect(await errorOf('coded')).toEqual({
      name: 'ToolCallerError',
      message: 'Bad cursor',
      code: 'invalid_cursor',
    });
    expect(await errorOf('uncoded')).toEqual({
      name: 'ToolCallerError',
      message: 'Bad input',
    });
    expect(await errorOf('internal')).toEqual({
      name: 'Error',
      message: 'Connection refused',
    });
  });
});

describe('resources', () => {
  test('resource _meta is passed through in resources/list and templates/list', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      resources: [
        resource('ui://test/view', {
          name: 'view',
          mimeType: 'text/html;profile=mcp-app',
          _meta: { ui: { prefersBorder: true } },
          read: async (uri) => ({ uri, text: '<html></html>' }),
        }),
        resourceTemplate('test://items/{id}', {
          name: 'item',
          _meta: { custom: 'value' },
          read: async (uri) => ({ uri, text: 'item' }),
        }),
      ],
    });

    const { client } = await setup({ server });

    const { resources } = await client.listResources();
    expect(resources[0]?._meta).toEqual({ ui: { prefersBorder: true } });

    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates[0]?._meta).toEqual({ custom: 'value' });
  });

  test('resources callback receives the request context', async () => {
    const seen: unknown[] = [];
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      resources: (ctx) => {
        seen.push(ctx?.mcpReq);
        return [
          resource('ui://test/view', {
            name: 'view',
            read: async (uri) => ({ uri, text: 'view' }),
          }),
        ];
      },
    });

    const { client } = await setup({ server });
    await client.listResources();
    await client.listResourceTemplates();
    await client.readResource({ uri: 'ui://test/view' });

    expect(seen).toHaveLength(3);
    expect(seen.every((mcpReq) => mcpReq !== undefined)).toBe(true);
  });
});

describe('extensions', () => {
  test('extensions are declared in server capabilities', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      tools: {},
      extensions: {
        'io.modelcontextprotocol/ui': {
          mimeTypes: ['text/html;profile=mcp-app'],
        },
      },
    });

    const { client } = await setup({ server });

    expect(client.getServerCapabilities()?.extensions).toEqual({
      'io.modelcontextprotocol/ui': {
        mimeTypes: ['text/html;profile=mcp-app'],
      },
    });
  });

  test('extensions are omitted when not configured', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '0.0.0',
      tools: {},
    });

    const { client } = await setup({ server });

    expect(client.getServerCapabilities()?.extensions).toBeUndefined();
  });
});

describe('resources helper', () => {
  test('should add scheme to resource URIs', () => {
    const output = resources('my-scheme', [
      resource('/schemas', {
        name: 'schemas',
        description: 'Postgres schemas',
        read: async () => [],
      }),
      resourceTemplate('/schemas/{schema}', {
        name: 'schema',
        description: 'Postgres schema',
        read: async () => [],
      }),
    ]);

    const outputUris = output.map((resource) =>
      'uri' in resource ? resource.uri : resource.uriTemplate
    );

    expect(outputUris).toEqual([
      'my-scheme:///schemas',
      'my-scheme:///schemas/{schema}',
    ]);
  });

  test('should not overwrite existing scheme in resource URIs', () => {
    const output = resources('my-scheme', [
      resource('/schemas', {
        name: 'schemas',
        description: 'Postgres schemas',
        read: async () => [],
      }),
      resourceTemplate('/schemas/{schema}', {
        name: 'schema',
        description: 'Postgres schema',
        read: async () => [],
      }),
    ]);

    const outputUris = output.map((resource) =>
      'uri' in resource ? resource.uri : resource.uriTemplate
    );

    expect(outputUris).toEqual([
      'my-scheme:///schemas',
      'my-scheme:///schemas/{schema}',
    ]);
  });
});

describe('legacy resource error compatibility', () => {
  test('preserves legacy isError envelope when a resource reader throws ProtocolError on 2025-11-25', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '1.0.0',
      resources: [
        resource('test://broken', {
          name: 'broken',
          read: async () => {
            throw new ProtocolError(
              ProtocolErrorCode.InternalError,
              'reader failed'
            );
          },
        }),
      ],
    });

    const { client } = await setup({ server });
    const raw = await client.request(
      { method: 'resources/read', params: { uri: 'test://broken' } },
      z.object({
        isError: z.boolean().optional(),
        content: z.array(z.object({ type: z.string(), text: z.string() })),
      })
    );

    expect(raw.isError).toBe(true);
    expect(JSON.parse(raw.content[0]?.text ?? '{}')).toMatchObject({
      error: {
        name: 'ProtocolError',
        message: expect.stringContaining('reader failed'),
      },
    });
  });

  test('preserves legacy isError envelope when dynamic resource resolver throws ProtocolError on 2025-11-25', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '1.0.0',
      resources: async () => {
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          'resolver failed'
        );
      },
    });

    const { client } = await setup({ server });
    const raw = await client.request(
      { method: 'resources/read', params: { uri: 'test://anything' } },
      z.object({
        isError: z.boolean().optional(),
        content: z.array(z.object({ type: z.string(), text: z.string() })),
      })
    );

    expect(raw.isError).toBe(true);
    expect(JSON.parse(raw.content[0]?.text ?? '{}')).toMatchObject({
      error: {
        name: 'ProtocolError',
        message: expect.stringContaining('resolver failed'),
      },
    });
  });

  test('preserves legacy Invalid URL isError envelope for malformed URI on 2025-11-25', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '1.0.0',
      resources: [
        resource('test://ok', {
          name: 'ok',
          read: async () => [],
        }),
      ],
    });
    const { client } = await setup({ server });
    const raw = await client.request(
      { method: 'resources/read', params: { uri: 'not a valid uri' } },
      z.object({
        isError: z.boolean().optional(),
        content: z.array(z.object({ type: z.string(), text: z.string() })),
      })
    );

    expect(raw.isError).toBe(true);
    expect(JSON.parse(raw.content[0]?.text ?? '{}')).toMatchObject({
      error: {
        name: 'TypeError',
        message: expect.stringContaining('Invalid URL'),
      },
    });
  });
});

describe('skills extension', () => {
  test('exposes skills/list, skills/get, and skill:// resources alongside base resources', async () => {
    const skillUri = 'skill://demo/SKILL.md';
    const skillText = '---\nname: demo\ndescription: Demo skill\n---\n';
    const server = createMcpServer({
      name: 'test-server',
      version: '1.0.0',
      resources: [
        resource('ui://app/index.html', {
          name: 'app',
          mimeType: 'text/html',
          read: async (uri) => ({
            uri,
            mimeType: 'text/html',
            text: '<p>ok</p>',
          }),
        }),
      ],
      skills: {
        list: () => ({
          skills: [
            {
              uri: skillUri,
              frontmatter: { name: 'demo', description: 'Demo skill' },
              resources: [
                {
                  uri: skillUri,
                  digest: `sha256:${'0'.repeat(64)}`,
                  size: skillText.length,
                },
              ],
            },
          ],
          ttlMs: 60_000,
          cacheScope: 'public',
        }),
        resources: () => [
          resource(skillUri, {
            name: 'SKILL.md',
            mimeType: 'text/markdown',
            read: async (uri) => ({
              uri,
              mimeType: 'text/markdown',
              text: skillText,
            }),
          }),
        ],
      },
    });

    const { client } = await setup({ server });
    expect(
      client.getServerCapabilities()?.extensions?.[
        'io.modelcontextprotocol/skills'
      ]
    ).toEqual({});

    const listed = await client.request(
      { method: 'skills/list', params: {} },
      z.object({
        skills: z.array(z.object({ uri: z.string() })),
      })
    );
    expect(listed.skills).toEqual([{ uri: skillUri }]);

    const fetched = await client.request(
      { method: 'skills/get', params: { uri: skillUri } },
      z.object({ skill: z.object({ uri: z.string() }) })
    );
    expect(fetched.skill.uri).toBe(skillUri);

    const readSkill = await client.readResource({ uri: skillUri });
    expect(readSkill.contents[0]).toMatchObject({ text: skillText });

    const readApp = await client.readResource({ uri: 'ui://app/index.html' });
    expect(readApp.contents[0]).toMatchObject({ text: '<p>ok</p>' });
  });

  test('isolates base resources when skills.resources fails', async () => {
    const server = createMcpServer({
      name: 'test-server',
      version: '1.0.0',
      resources: [
        resource('ui://app/index.html', {
          name: 'app',
          mimeType: 'text/html',
          read: async (uri) => ({
            uri,
            mimeType: 'text/html',
            text: '<p>ok</p>',
          }),
        }),
      ],
      skills: {
        list: () => ({ skills: [] }),
        resources: async () => {
          throw new Error('upstream skills down');
        },
      },
    });

    const { client } = await setup({ server });
    const listed = await client.listResources();
    expect(listed.resources.map((r) => r.uri)).toEqual(['ui://app/index.html']);

    const readApp = await client.readResource({ uri: 'ui://app/index.html' });
    expect(readApp.contents[0]).toMatchObject({ text: '<p>ok</p>' });
  });
});
