import { Client } from '@modelcontextprotocol/client';
import type { CallToolRequestParams } from '@modelcontextprotocol/client';
import { createMcpServer, StreamTransport } from '@supabase/mcp-utils';
import { describe, expect, test } from 'vitest';
import { z } from 'zod/v4';
import { MCP_CLIENT_NAME, MCP_CLIENT_VERSION } from '../../test/mocks.js';
import {
  injectableTool,
  limitRowsToBytes,
  sqlResultTruncationNotice,
} from './util.js';

/**
 * Sets up an MCP client and server for testing a set of tools.
 */
async function setup(tools: Record<string, ReturnType<typeof injectableTool>>) {
  const clientTransport = new StreamTransport();
  const serverTransport = new StreamTransport();

  clientTransport.readable.pipeTo(serverTransport.writable);
  serverTransport.readable.pipeTo(clientTransport.writable);

  const client = new Client(
    { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
    { capabilities: {} }
  );

  const server = createMcpServer({
    name: 'test-server',
    version: '0.0.0',
    tools,
  });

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

    if (!textContent || textContent.type !== 'text') {
      throw new Error('tool result content is not text');
    }

    const result = JSON.parse(textContent.text);

    if (output.isError) {
      throw new Error(result.error.message);
    }

    return result;
  }

  return { client, callTool };
}

describe('injectableTool', () => {
  test('hidden propagates to tools/list when no parameters are injected, but tool remains callable', async () => {
    const { client, callTool } = await setup({
      visible_tool: injectableTool({
        description: 'A visible tool',
        annotations: {
          title: 'Visible tool',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        parameters: z.object({ foo: z.string() }),
        outputSchema: z.object({ value: z.string() }),
        execute: async ({ foo }) => ({ value: foo }),
      }),
      hidden_tool: injectableTool({
        description: 'A hidden tool',
        hidden: true,
        annotations: {
          title: 'Hidden tool',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        parameters: z.object({ foo: z.string() }),
        outputSchema: z.object({ value: z.string() }),
        execute: async ({ foo }) => ({ value: foo }),
      }),
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);

    expect(toolNames).toContain('visible_tool');
    expect(toolNames).not.toContain('hidden_tool');

    await expect(
      callTool({ name: 'hidden_tool', arguments: { foo: 'bar' } })
    ).resolves.toEqual({ value: 'bar' });
  });

  test('hidden propagates to tools/list when parameters are injected, but tool remains callable', async () => {
    const { client, callTool } = await setup({
      hidden_tool: injectableTool({
        description: 'A hidden tool',
        hidden: true,
        annotations: {
          title: 'Hidden tool',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        parameters: z.object({ project_id: z.string(), foo: z.string() }),
        outputSchema: z.object({ value: z.string() }),
        inject: { project_id: 'abc' },
        execute: async ({ foo }) => ({ value: foo }),
      }),
    });

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).not.toContain('hidden_tool');

    await expect(
      callTool({ name: 'hidden_tool', arguments: { foo: 'bar' } })
    ).resolves.toEqual({ value: 'bar' });
  });
});

describe('limitRowsToBytes', () => {
  const jsonBytes = (value: unknown) =>
    new TextEncoder().encode(JSON.stringify(value)).byteLength;

  test('returns rows that fit as is', () => {
    const rows = [{ id: 1 }, { id: 2 }];
    const limited = limitRowsToBytes(rows, jsonBytes(rows));
    expect(limited).toEqual({ truncated: false, rows });
    expect(limited.rows).toBe(rows);
  });

  test('cuts at the first row that does not fit', () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const limited = limitRowsToBytes(rows, jsonBytes(rows.slice(0, 2)));
    expect(limited).toEqual({
      truncated: true,
      rows: [{ id: 1 }, { id: 2 }],
      shownRows: 2,
      totalRows: 3,
    });
  });

  test('one byte under the full size drops the last row', () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const limited = limitRowsToBytes(rows, jsonBytes(rows) - 1);
    expect(limited).toMatchObject({ truncated: true, shownRows: 2 });
  });

  test('shows no rows when the first row alone is too large', () => {
    const rows = [{ body: 'x'.repeat(100) }, { body: 'y' }];
    expect(limitRowsToBytes(rows, 50)).toEqual({
      truncated: true,
      rows: [],
      shownRows: 0,
      totalRows: 2,
    });
  });

  test('counts UTF-8 bytes, not characters', () => {
    // Each "é" is 1 character but 2 bytes.
    const rows = [{ name: 'é'.repeat(10) }, { name: 'é'.repeat(10) }];
    const firstRowBytes = jsonBytes(rows.slice(0, 1));
    expect(JSON.stringify(rows.slice(0, 1)).length).toBeLessThan(firstRowBytes);
    expect(limitRowsToBytes(rows, JSON.stringify(rows).length)).toMatchObject({
      truncated: true,
      shownRows: 1,
    });
  });

  test('counts undefined entries the way JSON.stringify writes them', () => {
    const rows = [undefined, { id: 1 }];
    expect(limitRowsToBytes(rows, jsonBytes(rows))).toEqual({
      truncated: false,
      rows,
    });
  });

  test('leaves empty arrays, non-arrays and an Infinity limit alone', () => {
    expect(limitRowsToBytes([], 1)).toEqual({ truncated: false, rows: [] });
    const object = { rows: [{ id: 1 }] };
    expect(limitRowsToBytes(object, 1).rows).toBe(object);
    const rows = [{ body: 'x'.repeat(1000) }];
    expect(limitRowsToBytes(rows, Number.POSITIVE_INFINITY).rows).toBe(rows);
  });
});

describe('sqlResultTruncationNotice', () => {
  test('says how many rows are shown and warns against re-running writes', () => {
    const notice = sqlResultTruncationNotice({
      shownRows: 70,
      totalRows: 1000,
      maxBytes: 50_000,
    });
    expect(notice).toContain('Only the first 70 of 1000 rows are shown');
    expect(notice).toContain('50000-byte result limit');
    expect(notice).toContain('LIMIT and OFFSET');
    expect(notice).toContain('do not run it again');
  });

  test('explains an empty result caused by one oversized row', () => {
    const notice = sqlResultTruncationNotice({
      shownRows: 0,
      totalRows: 3,
      maxBytes: 100,
    });
    expect(notice).toContain('No rows are shown');
    expect(notice).toContain('the first of the 3 rows');
    expect(notice).toContain('rows alone is larger');
    expect(notice).toContain('do not run it again');
  });
});
