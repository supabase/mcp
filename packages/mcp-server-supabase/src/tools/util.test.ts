import { Client } from '@modelcontextprotocol/client';
import type { CallToolRequestParams } from '@modelcontextprotocol/client';
import { createMcpServer, StreamTransport } from '@supabase/mcp-utils';
import { describe, expect, test } from 'vitest';
import { z } from 'zod/v4';
import { MCP_CLIENT_NAME, MCP_CLIENT_VERSION } from '../../test/mocks.js';
import {
  countRowsWithinBytes,
  cutToUtf8Bytes,
  injectableTool,
  limitSqlResult,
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

const utf8Bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const jsonBytes = (value: unknown) => utf8Bytes(JSON.stringify(value));

describe('countRowsWithinBytes', () => {
  test('counts every row when the JSON fits exactly', () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    expect(countRowsWithinBytes(rows, jsonBytes(rows))).toBe(3);
  });

  test('one byte under the full size drops the last row', () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    expect(countRowsWithinBytes(rows, jsonBytes(rows) - 1)).toBe(2);
  });

  test('counts bytes, not characters', () => {
    const rows = [{ s: 'é' }, { s: '€' }, { s: '😀' }];
    expect(countRowsWithinBytes(rows, jsonBytes(rows))).toBe(3);
    expect(countRowsWithinBytes(rows, jsonBytes(rows) - 1)).toBe(2);
  });

  test('is 0 when the first row alone is too large', () => {
    expect(countRowsWithinBytes([{ body: 'x'.repeat(100) }], 50)).toBe(0);
  });

  test('counts undefined as null, as JSON.stringify writes it', () => {
    const rows = [undefined, 1];
    expect(countRowsWithinBytes(rows, utf8Bytes('[null,1]'))).toBe(2);
    expect(countRowsWithinBytes(rows, utf8Bytes('[null,1]') - 1)).toBe(1);
  });

  test('is 0 for no rows', () => {
    expect(countRowsWithinBytes([], 2)).toBe(0);
  });
});

describe('cutToUtf8Bytes', () => {
  test('returns text that fits as is', () => {
    expect(cutToUtf8Bytes('abc', 3)).toBe('abc');
  });

  test('never splits a character', () => {
    // é is 2 bytes, € is 3 and 😀 is 4.
    const text = 'aé€😀b';
    const sizes = [0, 1, 3, 6, 10, 11];
    for (let max = 0; max <= 11; max++) {
      const cut = cutToUtf8Bytes(text, max);
      expect(text.startsWith(cut)).toBe(true);
      expect(utf8Bytes(cut)).toBe(Math.max(...sizes.filter((n) => n <= max)));
      expect(cut).not.toContain('\uFFFD');
    }
  });
  test('drops an emoji whose two code units would be split', () => {
    // At 3 bytes the slice keeps 'a' and half of the emoji.
    expect(cutToUtf8Bytes('a😀', 3)).toBe('a');
    expect(cutToUtf8Bytes('a😀', 5)).toBe('a😀');
  });
});

describe('limitSqlResult', () => {
  function untrusted(result: string) {
    const match = result.match(
      /<untrusted-data-([\w-]+)>\n\s*([\s\S]*?)\n\s*<\/untrusted-data-\1>/
    );
    if (!match) throw new Error('result has no untrusted data boundary');
    return {
      notice: result.slice(0, result.indexOf('Below is')).trim(),
      data: match[2]!,
    };
  }

  test('returns rows that fit with no notice', () => {
    const rows = [{ id: 1 }, { id: 2 }];
    const { notice, data } = untrusted(limitSqlResult(rows, jsonBytes(rows)));
    expect(notice).toBe('');
    expect(JSON.parse(data)).toEqual(rows);
  });

  test('leaves non-array results alone', () => {
    const { notice, data } = untrusted(limitSqlResult({ ok: true }, 1));
    expect(notice).toBe('');
    expect(JSON.parse(data)).toEqual({ ok: true });
  });

  test('returns every row when the limit is Infinity', () => {
    const rows = Array.from({ length: 1_000 }, (_, id) => ({ id }));
    const { notice, data } = untrusted(
      limitSqlResult(rows, Number.POSITIVE_INFINITY)
    );
    expect(notice).toBe('');
    expect(JSON.parse(data)).toHaveLength(1_000);
  });

  test('keeps the rows that fit and says how many were shown', () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const { notice, data } = untrusted(
      limitSqlResult(rows, jsonBytes(rows) - 1)
    );
    expect(JSON.parse(data)).toEqual([{ id: 1 }, { id: 2 }]);
    expect(notice).toBe(
      `Showing 2 of 3 rows, because the full result is larger than the ${jsonBytes(rows) - 1}-byte limit. Don't rerun a statement that may change data. To see more, use a separate SELECT with ORDER BY, LIMIT and OFFSET, or select fewer columns.`
    );
  });

  test('shows the start of a first row that is over the limit', () => {
    const rows = [{ json_agg: [{ id: 1, body: 'x'.repeat(200) }] }, { id: 2 }];
    const { notice, data } = untrusted(limitSqlResult(rows, 50));
    expect(utf8Bytes(data)).toBe(50);
    expect(JSON.stringify(rows).startsWith(data)).toBe(true);
    expect(notice).toContain(
      'Showing only the start of row 1 of 2: that row alone is larger than the 50-byte limit, so its JSON below is cut short and incomplete.'
    );
    expect(notice).toContain("Don't rerun a statement that may change data.");
  });

  test('cuts a first row between characters, not inside one', () => {
    const rows = [{ s: '€'.repeat(100) }];
    const { data } = untrusted(limitSqlResult(rows, 50));
    expect(utf8Bytes(data)).toBeLessThanOrEqual(50);
    expect(utf8Bytes(data)).toBeGreaterThan(47);
    expect(JSON.stringify(rows).startsWith(data)).toBe(true);
  });
});
