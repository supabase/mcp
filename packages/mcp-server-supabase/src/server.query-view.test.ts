import {
  type CallToolResult,
  isInputRequiredResult,
  type Client,
} from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createProjectFixture } from '../test/mocks.js';
import { callModernTool, createServerHarness } from '../test/server-harness.js';
import { APPS_CLIENT_CAPABILITIES } from '../test/apps-fixtures.js';
import { VIEW_DATA_META_KEY } from './apps/index.js';
import {
  SHOW_QUERY_ROW_LIMIT,
  type ShowQueryViewData,
} from './apps/show-query.js';

const harness = createServerHarness();

beforeEach(() => harness.reset());
afterEach(() => harness.close());

describe('show_query', () => {
  const ROWS = [
    { id: 1, email: 'a@example.com' },
    { id: 2, email: 'b@example.com' },
  ];

  async function setup(options: { clientCapabilities?: object } = {}) {
    const harnessResult = await harness.setupModern({
      experimentalApps: true,
      clientCapabilities: APPS_CLIENT_CAPABILITIES,
      ...options,
    });
    return harnessResult;
  }

  async function show(
    client: Client,
    args: Record<string, unknown>
  ): Promise<CallToolResult> {
    const result = await callModernTool(client, {
      name: 'show_query',
      arguments: args,
    });
    if (isInputRequiredResult(result)) throw new Error('expected a result');
    return result;
  }

  test('gives the model a sentence and the view the rows', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    const executeSql = vi
      .spyOn(platform.database!, 'executeSql')
      .mockResolvedValue(ROWS);

    const result = await show(client, {
      project_id: project.id,
      sql: 'select id, email from users order by id limit 10',
      title: 'Newest users',
    });

    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([
      {
        type: 'text',
        text: 'Opened the query view for the user. It shows 2 rows. To read the data yourself, use execute_sql.',
      },
    ]);
    const data = result._meta?.[VIEW_DATA_META_KEY] as ShowQueryViewData;
    expect(data).toMatchObject({
      sql: 'select id, email from users order by id limit 10',
      title: 'Newest users',
      rows: ROWS,
      truncated: false,
    });
    expect(executeSql).toHaveBeenCalledTimes(1);
  });

  test('always runs read-only, even on a server that allows writes', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    const executeSql = vi
      .spyOn(platform.database!, 'executeSql')
      .mockResolvedValue([]);

    await show(client, {
      project_id: project.id,
      sql: 'with d as (delete from users returning *) select * from d',
    });

    expect(executeSql.mock.calls[0]?.[1]).toMatchObject({ read_only: true });
  });

  test('rejects more than one statement, in both tools, before running any SQL', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    const executeSql = vi
      .spyOn(platform.database!, 'executeSql')
      .mockResolvedValue(ROWS);

    for (const name of ['show_query', 'app_run_query']) {
      for (const sql of [
        'select 1; select 2;',
        'select 1; reset role; drop table users',
      ]) {
        const result = await callModernTool(client, {
          name,
          arguments: { project_id: project.id, sql },
        });
        expect(result, `${name}: ${sql}`).toMatchObject({ isError: true });
        // The caller sent it, so hosts must not read it as a server fault.
        expect(JSON.stringify(result.content)).toContain('ToolCallerError');
      }
    }
    expect(executeSql).not.toHaveBeenCalled();

    // One statement still runs, with or without a trailing semicolon, and
    // semicolons inside a string are not statement breaks.
    await show(client, { project_id: project.id, sql: "select ';' as x;" });
    expect(executeSql).toHaveBeenCalledTimes(1);
  });

  test('only shows read queries, in both tools, before running any SQL', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    const executeSql = vi
      .spyOn(platform.database!, 'executeSql')
      .mockResolvedValue([{ x: 1 }]);

    for (const name of ['show_query', 'app_run_query']) {
      for (const sql of [
        'do $$ begin perform 1; end $$',
        'call refresh_orders()',
        'insert into users default values',
        'create table t (id int)',
      ]) {
        const result = await callModernTool(client, {
          name,
          arguments: { project_id: project.id, sql },
        });
        expect(result, `${name}: ${sql}`).toMatchObject({ isError: true });
        // The caller sent it, so hosts must not read it as a server fault.
        expect(JSON.stringify(result.content)).toContain('ToolCallerError');
      }
    }
    expect(executeSql).not.toHaveBeenCalled();

    for (const sql of [
      'select 1',
      '  -- note\n  WITH t AS (select 1) select * from t',
      'values (1), (2)',
      'table users',
      'show search_path',
      'explain select 1',
      '(select 1) union (select 2)',
    ]) {
      await show(client, { project_id: project.id, sql });
    }
    expect(executeSql).toHaveBeenCalledTimes(7);
  });

  test('sends at most the row limit and says the rest were dropped', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    vi.spyOn(platform.database!, 'executeSql').mockResolvedValue(
      Array.from({ length: SHOW_QUERY_ROW_LIMIT + 5 }, (_, id) => ({ id }))
    );

    const result = await show(client, {
      project_id: project.id,
      sql: 'select 1',
    });

    const data = result._meta?.[VIEW_DATA_META_KEY] as ShowQueryViewData;
    expect(data.rows).toHaveLength(SHOW_QUERY_ROW_LIMIT);
    expect(data.truncated).toBe(true);
  });

  test('asks the database for one row past the cap, unless the query has its own LIMIT', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    const executeSql = vi
      .spyOn(platform.database!, 'executeSql')
      .mockResolvedValue(ROWS);

    await show(client, { project_id: project.id, sql: 'select * from users' });
    await show(client, {
      project_id: project.id,
      sql: 'select * from users limit 5000',
    });
    await show(client, {
      project_id: project.id,
      sql: 'select * from users -- newest first',
    });

    expect(executeSql.mock.calls.map(([, options]) => options.query)).toEqual([
      `select * from users limit ${SHOW_QUERY_ROW_LIMIT + 1};`,
      'select * from users limit 5000',
      `select * from users limit ${SHOW_QUERY_ROW_LIMIT + 1};`,
    ]);
  });

  test('keeps the rows that fit in the size budget and marks the result truncated', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    const row = { blob: 'x'.repeat(30_000) };
    vi.spyOn(platform.database!, 'executeSql').mockResolvedValue(
      Array.from({ length: 8 }, () => row)
    );

    const result = await show(client, {
      project_id: project.id,
      sql: 'select 1',
    });

    const data = result._meta?.[VIEW_DATA_META_KEY] as {
      rows: unknown[];
      truncated: boolean;
    };
    expect(result.isError).toBeFalsy();
    expect(data.rows).toHaveLength(3);
    expect(data.truncated).toBe(true);
    expect(JSON.stringify(result.content)).toContain('first 3');
  });

  test('counts the budget as the exact JSON size of the rows sent', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    // `[{"blob":"…"}]` is 13 bytes plus the blob: 100,000 in all, then 1 more.
    const executeSql = vi
      .spyOn(platform.database!, 'executeSql')
      .mockResolvedValueOnce([{ blob: 'x'.repeat(99_987) }])
      .mockResolvedValueOnce([{ blob: 'x'.repeat(99_988) }]);

    const rowsShown = async () => {
      const result = await show(client, {
        project_id: project.id,
        sql: 'select 1',
      });
      return (result._meta?.[VIEW_DATA_META_KEY] as { rows: unknown[] }).rows
        .length;
    };
    expect(await rowsShown()).toBe(1);
    expect(await rowsShown()).toBe(0);
    expect(executeSql).toHaveBeenCalledTimes(2);
  });

  test('sends no rows, marked truncated, when the first row is over the budget', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    vi.spyOn(platform.database!, 'executeSql').mockResolvedValue([
      { blob: 'x'.repeat(100_100) },
    ]);

    const result = await show(client, {
      project_id: project.id,
      sql: 'select 1',
    });

    const data = result._meta?.[VIEW_DATA_META_KEY] as {
      rows: unknown[];
      truncated: boolean;
    };
    expect(data.rows).toHaveLength(0);
    expect(data.truncated).toBe(true);
    // The model must not read this as an empty result.
    const text = JSON.stringify(result.content);
    expect(text).toContain('first is too large');
    expect(text).not.toContain('0 rows');
  });

  test.each(['show_query', 'app_run_query'])(
    '%s tells the user to select less when the platform refuses a result that is too large',
    async (name) => {
      const { project } = await createProjectFixture();
      const { client, platform } = await setup();
      // A platform that buffers results throws at `max_result_bytes`, instead
      // of returning the rows it had read.
      const tooLarge = new Error('Result exceeds 100000 bytes.');
      tooLarge.name = 'ResultTooLargeError';
      vi.spyOn(platform.database!, 'executeSql').mockRejectedValue(tooLarge);

      const result = await callModernTool(client, {
        name,
        arguments: { project_id: project.id, sql: 'select * from wide_table' },
      });
      if (isInputRequiredResult(result)) throw new Error('expected a result');

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain(
        'Select fewer columns, or add a smaller LIMIT.'
      );
      expect(JSON.stringify(result.content)).toContain('ToolCallerError');
      expect(result._meta?.[VIEW_DATA_META_KEY]).toBeUndefined();
    }
  );

  test('is neither listed nor callable without MCP Apps', async () => {
    const { project } = await createProjectFixture();
    const { client } = await setup({ clientCapabilities: {} });

    const { tools } = await client.listTools();
    for (const name of ['show_query', 'app_run_query']) {
      expect(tools.map((tool) => tool.name)).not.toContain(name);
      const result = await callModernTool(client, {
        name,
        arguments: { project_id: project.id, sql: 'select 1' },
      });
      expect(result, name).toMatchObject({ isError: true });
    }
  });

  test('app_run_query is listed for the view only, and sends the rows to the view, not the model', async () => {
    const { project } = await createProjectFixture();
    const { client, platform } = await setup();
    const executeSql = vi
      .spyOn(platform.database!, 'executeSql')
      .mockResolvedValue(ROWS);

    const { tools } = await client.listTools();
    expect(tools.find((tool) => tool.name === 'app_run_query')?._meta).toEqual({
      ui: { visibility: ['app'] },
    });

    const result = await callModernTool(client, {
      name: 'app_run_query',
      arguments: {
        project_id: project.id,
        sql: 'with d as (delete from users returning *) select * from d',
      },
    });
    if (isInputRequiredResult(result)) throw new Error('expected a result');
    expect(result._meta?.[VIEW_DATA_META_KEY]).toMatchObject({
      rows: ROWS,
      truncated: false,
    });
    // The model reads `content`, so no row may be in it.
    expect(JSON.stringify(result.content)).not.toContain('a@example.com');
    expect(executeSql.mock.calls[0]?.[1]).toMatchObject({ read_only: true });
  });
});
