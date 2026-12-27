import {
  ACCESS_TOKEN,
  API_URL,
  createProjectFixture,
  MCP_CLIENT_NAME,
  MCP_CLIENT_VERSION,
} from '../test/mocks.js';
import { expectTerminalResult } from '../test/confirmation-results.js';
import { callModernTool, createServerHarness } from '../test/server-harness.js';
import { listTablesSql } from './pg-meta/index.js';
import { createSupabaseApiPlatform } from './platform/api-platform.js';
import type { SupabaseMcpServerOptions } from './server.js';
import * as destructiveSql from './tools/destructive-sql.js';
import { isInputRequiredResult } from '@modelcontextprotocol/client';
import type {
  CallToolRequestParams,
  CallToolResult,
  ClientCapabilities,
  InputRequiredResult,
} from '@modelcontextprotocol/client';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const harness = createServerHarness();
const setup = harness.setup;

beforeEach(() => harness.reset());
afterEach(() => harness.close());

const setupModern = harness.setupModern;

const ELICITATION_REQUEST_STATE: NonNullable<
  SupabaseMcpServerOptions['elicitation']
>['requestState'] = {
  key: 'a'.repeat(32),
  principal: 'test-user',
};

const COST_CONFIRMATION: NonNullable<
  NonNullable<SupabaseMcpServerOptions['elicitation']>['confirmation']
> = {
  enabledTools: [
    'create_project',
    'create_branch',
    'execute_sql',
    'apply_migration',
  ],
};

const FORM_CAPABLE: ClientCapabilities = { elicitation: { form: {} } };

describe('tools', () => {
  test('execute sql', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const query = 'select 1+1 as sum';

    const result = await callTool({
      name: 'execute_sql',
      arguments: {
        project_id: project.id,
        query,
      },
    });

    expect(result.result).toContain('untrusted user data');
    expect(result.result).toMatch(
      /<untrusted-data-\w{8}-\w{4}-\w{4}-\w{4}-\w{12}>/
    );
    expect(result.result).toContain(JSON.stringify([{ sum: 2 }]));
    expect(result.result).toMatch(
      /<\/untrusted-data-\w{8}-\w{4}-\w{4}-\w{4}-\w{12}>/
    );
  });

  test('can run read queries in read-only mode', async () => {
    const { callTool } = await setup({ readOnly: true });

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const query = 'select 1+1 as sum';

    const result = await callTool({
      name: 'execute_sql',
      arguments: {
        project_id: project.id,
        query,
      },
    });

    expect(result.result).toContain('untrusted user data');
    expect(result.result).toMatch(
      /<untrusted-data-\w{8}-\w{4}-\w{4}-\w{4}-\w{12}>/
    );
    expect(result.result).toContain(JSON.stringify([{ sum: 2 }]));
    expect(result.result).toMatch(
      /<\/untrusted-data-\w{8}-\w{4}-\w{4}-\w{4}-\w{12}>/
    );
  });

  test('cannot run write queries in read-only mode', async () => {
    const { callTool } = await setup({ readOnly: true });

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const query =
      'create table test (id integer generated always as identity primary key)';

    const resultPromise = callTool({
      name: 'execute_sql',
      arguments: {
        project_id: project.id,
        query,
      },
    });

    await expect(resultPromise).rejects.toThrow(
      'permission denied for schema public'
    );
  });

  test('apply migration, list migrations, check tables', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const name = 'test_migration';
    const query =
      'create table test (id integer generated always as identity primary key)';

    const result = await callTool({
      name: 'apply_migration',
      arguments: {
        project_id: project.id,
        name,
        query,
      },
    });

    expect(result).toEqual({ success: true });

    const listMigrationsResult = await callTool({
      name: 'list_migrations',
      arguments: {
        project_id: project.id,
      },
    });

    expect(listMigrationsResult.migrations).toEqual([
      {
        name,
        version: expect.stringMatching(/^\d{14}$/),
      },
    ]);

    const listTablesResult = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    expect(listTablesResult.tables).toEqual([
      {
        name: 'public.test',
        rls_enabled: false,
        rows: 0,
        columns: [
          {
            name: 'id',
            data_type: 'integer',
            format: 'int4',
            options: ['identity', 'updatable'],
            identity_generation: 'ALWAYS',
          },
        ],
        primary_keys: ['id'],
      },
    ]);
    expect(listTablesResult.advisory).toEqual(
      expect.objectContaining({ id: 'rls_disabled' })
    );
  });

  test('list_tables returns compact summary by default', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(
      'create table test (id integer generated always as identity primary key)'
    );

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
      },
    });

    // The default `schemas: ['public']` is passed through to the advisory.
    expect(result.advisory.message).toContain('other schemas were not checked');
    expect(result).toEqual({
      tables: [
        {
          name: 'public.test',
          rls_enabled: false,
          rows: 0,
        },
      ],
      advisory: {
        id: 'rls_disabled',
        priority: 1,
        level: 'critical',
        title: 'Row Level Security is disabled',
        message: expect.stringContaining('public.test'),
        remediation_sql:
          'ALTER TABLE "public"."test" ENABLE ROW LEVEL SECURITY;',
        doc_url: expect.stringContaining('row-level-security'),
      },
    });
  });

  test('list_tables returns full details when verbose is true', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table users (id integer generated always as identity primary key);
      create table orders (
        id integer generated always as identity primary key,
        user_id integer references users(id)
      );
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    // Verbose mode should include columns, primary_keys, and foreign_key_constraints
    const ordersTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.orders'
    );
    expect(ordersTable).toEqual(
      expect.objectContaining({
        columns: expect.arrayContaining([
          expect.objectContaining({ name: 'id' }),
          expect.objectContaining({ name: 'user_id' }),
        ]),
        primary_keys: ['id'],
        foreign_key_constraints: [
          expect.objectContaining({
            source_table: 'public.orders',
            source_columns: ['user_id'],
            target_table: 'public.users',
            target_columns: ['id'],
          }),
        ],
      })
    );
  });

  test('list tables returns columns in ordinal position order after ALTER COLUMN', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table people (id integer, email text, name text, age integer);
      alter table people alter column email set not null;
      alter table people alter column id set default 0;
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const peopleTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.people'
    );
    expect(peopleTable.columns.map((c: { name: string }) => c.name)).toEqual([
      'id',
      'email',
      'name',
      'age',
    ]);
  });

  test('list tables returns the check expression for NOT VALID and NO INHERIT constraints', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table checks (a integer, b integer, c integer);
      alter table checks add constraint a_positive check (a > 0) not valid;
      alter table checks add constraint b_positive check (b > 0) no inherit;
      alter table checks add constraint c_positive check (c > 0);
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const checksTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.checks'
    );
    expect(
      checksTable.columns.map((c: { name: string; check?: string }) => [
        c.name,
        c.check,
      ])
    ).toEqual([
      ['a', 'a > 0'],
      ['b', 'b > 0'],
      ['c', 'c > 0'],
    ]);
  });

  test('list tables aggregates only the columns of each listed table', async () => {
    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(
      'create table people (id integer, name text); create table places (id integer, name text, lat real, lng real);'
    );

    type PlanNode = {
      Output?: string[];
      'Actual Rows': number;
      'Actual Loops': number;
      Plans?: PlanNode[];
    };
    const { query, parameters } = listTablesSql(['public']);
    const { rows } = await project.db.query<{
      'QUERY PLAN': [{ Plan: PlanNode }];
    }>(`explain (analyze, verbose, format json) ${query}`, parameters);
    const nodes = (node: PlanNode): PlanNode[] => [
      node,
      ...(node.Plans ?? []).flatMap(nodes),
    ];
    const columnsAggregate = nodes(rows[0]!['QUERY PLAN'][0].Plan).find(
      (node) => node.Output?.[0]?.startsWith('array_agg(row_to_json(')
    );

    expect(columnsAggregate).toBeDefined();
    const input = columnsAggregate?.Plans?.[0];

    // Filtering inside the aggregate fed it every column in the database.
    // `Actual Rows` is an average per loop, so the total is rows times loops.
    expect((input?.['Actual Rows'] ?? 0) * (input?.['Actual Loops'] ?? 0)).toBe(
      6
    );
  });

  test('list tables marks columns with a single-column unique index as unique', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table uniques (
        id integer primary key,
        by_constraint text unique,
        by_index text,
        by_partial_index text,
        by_expression_index text,
        by_composite_a text,
        by_composite_b text,
        by_plain_index text
      );
      create unique index on uniques (by_index);
      create unique index on uniques (by_partial_index) where id > 0;
      create unique index on uniques (lower(by_expression_index));
      create unique index on uniques (by_composite_a, by_composite_b);
      create index on uniques (by_plain_index);

      -- An index on only the parent stays invalid until every partition has one
      create table uniques_part (k int) partition by range (k);
      create table uniques_part_1 partition of uniques_part for values from (0) to (10);
      create unique index on only uniques_part (k);
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const uniquesTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.uniques'
    );
    expect(
      uniquesTable.columns.map((c: { name: string; options: string[] }) => [
        c.name,
        c.options.includes('unique'),
      ])
    ).toEqual([
      ['id', false],
      ['by_constraint', true],
      ['by_index', true],
      ['by_partial_index', false],
      ['by_expression_index', false],
      ['by_composite_a', false],
      ['by_composite_b', false],
      ['by_plain_index', false],
    ]);

    const partitionedTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.uniques_part'
    );
    expect(
      partitionedTable.columns.map((c: { name: string; options: string[] }) => [
        c.name,
        c.options.includes('unique'),
      ])
    ).toEqual([['k', false]]);
  });

  test('composite FK is grouped as one constraint with positionally ordered columns', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table parent (
        y int,
        x int,
        primary key (y, x)
      );
      create table child (
        b int,
        a int,
        constraint child_parent_fk
          foreign key (b, a) references parent (y, x)
      );
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const childTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.child'
    );

    // exactly one constraint row - not one per column pair
    expect(childTable.foreign_key_constraints).toHaveLength(1);
    expect(childTable.foreign_key_constraints[0]).toEqual(
      expect.objectContaining({
        name: 'child_parent_fk',
        source_table: 'public.child',
        source_columns: ['b', 'a'],
        target_table: 'public.parent',
        target_columns: ['y', 'x'],
      })
    );
  });

  test('primary_keys follows key order and excludes INCLUDE columns', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table membership (
        org_id int not null,
        user_id int not null,
        primary key (user_id, org_id)
      );
      create table inc (a int not null, b int not null);
      create unique index inc_pk_idx on inc (a) include (b);
      alter table inc add constraint inc_pk primary key using index inc_pk_idx;
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const primaryKeys = (name: string) =>
      result.tables.find((t: { name: string }) => t.name === name).primary_keys;

    expect(primaryKeys('public.membership')).toEqual(['user_id', 'org_id']);
    expect(primaryKeys('public.inc')).toEqual(['a']);
  });

  test('single-column FK is represented with one-element arrays', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table parent (
        id int primary key
      );
      create table child (
        parent_id int,
        constraint child_parent_fk
          foreign key (parent_id) references parent (id)
      );
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const childTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.child'
    );

    expect(childTable.foreign_key_constraints).toHaveLength(1);
    expect(childTable.foreign_key_constraints[0]).toEqual(
      expect.objectContaining({
        name: 'child_parent_fk',
        source_table: 'public.child',
        source_columns: ['parent_id'],
        target_table: 'public.parent',
        target_columns: ['id'],
      })
    );
  });

  test('self-referential composite FK is reported once with correct pairing', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table node (
        a int,
        b int,
        parent_a int,
        parent_b int,
        primary key (a, b),
        constraint node_parent_fk
          foreign key (parent_a, parent_b) references node (a, b)
      );
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const nodeTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.node'
    );

    const selfFk = nodeTable.foreign_key_constraints.filter(
      (fk: { name: string }) => fk.name === 'node_parent_fk'
    );
    expect(selfFk).toHaveLength(1);
    expect(selfFk[0]).toEqual(
      expect.objectContaining({
        source_table: 'public.node',
        source_columns: ['parent_a', 'parent_b'],
        target_table: 'public.node',
        target_columns: ['a', 'b'],
      })
    );
  });

  test('two independent composite FKs between the same tables stay separate', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table parent (
        x int,
        y int,
        primary key (x, y)
      );
      create table child (
        a1 int,
        a2 int,
        b1 int,
        b2 int,
        constraint child_fk_a
          foreign key (a1, a2) references parent (x, y),
        constraint child_fk_b
          foreign key (b1, b2) references parent (x, y)
      );
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const childTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.child'
    );

    const fkA = childTable.foreign_key_constraints.find(
      (fk: { name: string }) => fk.name === 'child_fk_a'
    );
    const fkB = childTable.foreign_key_constraints.find(
      (fk: { name: string }) => fk.name === 'child_fk_b'
    );
    expect(fkA).toEqual(
      expect.objectContaining({
        source_columns: ['a1', 'a2'],
        target_columns: ['x', 'y'],
      })
    );
    expect(fkB).toEqual(
      expect.objectContaining({
        source_columns: ['b1', 'b2'],
        target_columns: ['x', 'y'],
      })
    );
  });

  test('three-column composite FK preserves column order', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table parent (
        p int,
        q int,
        r int,
        primary key (p, q, r)
      );
      create table child (
        c int,
        b int,
        a int,
        constraint child_parent_fk
          foreign key (c, b, a) references parent (p, q, r)
      );
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const childTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.child'
    );

    expect(childTable.foreign_key_constraints).toHaveLength(1);
    expect(childTable.foreign_key_constraints[0]).toEqual(
      expect.objectContaining({
        source_columns: ['c', 'b', 'a'],
        target_columns: ['p', 'q', 'r'],
      })
    );
  });

  test('cross-schema composite FK is schema-qualified on both sides', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create schema other;
      create table other.parent (
        x int,
        y int,
        primary key (x, y)
      );
      create table child (
        a int,
        b int,
        constraint child_parent_fk
          foreign key (a, b) references other.parent (x, y)
      );
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public', 'other'],
        verbose: true,
      },
    });

    const childTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.child'
    );

    expect(childTable.foreign_key_constraints).toHaveLength(1);
    expect(childTable.foreign_key_constraints[0]).toEqual(
      expect.objectContaining({
        source_table: 'public.child',
        source_columns: ['a', 'b'],
        target_table: 'other.parent',
        target_columns: ['x', 'y'],
      })
    );
  });

  test('composite FK referencing a non-primary unique constraint is grouped correctly', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table parent (
        id int primary key,
        x int,
        y int,
        constraint parent_xy_unique unique (x, y)
      );
      create table child (
        a int,
        b int,
        constraint child_parent_fk
          foreign key (a, b) references parent (x, y)
      );
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const childTable = result.tables.find(
      (t: { name: string }) => t.name === 'public.child'
    );

    expect(childTable.foreign_key_constraints).toHaveLength(1);
    expect(childTable.foreign_key_constraints[0]).toEqual(
      expect.objectContaining({
        name: 'child_parent_fk',
        source_columns: ['a', 'b'],
        target_columns: ['x', 'y'],
      })
    );
  });

  test('same constraint name on different tables is not merged', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table parent (
        id int primary key
      );
      create table child_a (
        parent_id int,
        constraint fk_parent
          foreign key (parent_id) references parent (id)
      );
      create table child_b (
        parent_id int,
        constraint fk_parent
          foreign key (parent_id) references parent (id)
      );
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const childA = result.tables.find(
      (t: { name: string }) => t.name === 'public.child_a'
    );
    const childB = result.tables.find(
      (t: { name: string }) => t.name === 'public.child_b'
    );

    expect(
      childA.foreign_key_constraints.filter(
        (fk: { name: string }) => fk.name === 'fk_parent'
      )
    ).toHaveLength(1);
    expect(
      childB.foreign_key_constraints.filter(
        (fk: { name: string }) => fk.name === 'fk_parent'
      )
    ).toHaveLength(1);
  });

  test('partition clones of an FK are not reported as separate constraints', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table orders (
        id int primary key
      ) partition by hash (id);
      create table orders_p0 partition of orders
        for values with (modulus 2, remainder 0);
      create table orders_p1 partition of orders
        for values with (modulus 2, remainder 1);
      create table order_items (
        order_id int references orders (id)
      );

      create table users (
        id int primary key
      );
      create table tags (
        id int primary key
      );
      create table events (
        user_id int references users (id),
        tag_id int,
        created_at date
      ) partition by range (created_at);
      create table events_2025 partition of events
        for values from ('2025-01-01') to ('2026-01-01');
      create table events_2026 partition of events
        for values from ('2026-01-01') to ('2027-01-01');
      alter table events_2025
        add constraint events_2025_tag_fk
          foreign key (tag_id) references tags (id);
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
        verbose: true,
      },
    });

    const fks = (name: string) =>
      result.tables.find((t: { name: string }) => t.name === name)
        .foreign_key_constraints;

    const orderItemsFk = {
      name: 'order_items_order_id_fkey',
      source_table: 'public.order_items',
      source_columns: ['order_id'],
      target_table: 'public.orders',
      target_columns: ['id'],
    };
    const eventsFk = {
      name: 'events_user_id_fkey',
      source_table: 'public.events',
      source_columns: ['user_id'],
      target_table: 'public.users',
      target_columns: ['id'],
    };
    const partitionFk = {
      name: 'events_2025_tag_fk',
      source_table: 'public.events_2025',
      source_columns: ['tag_id'],
      target_table: 'public.tags',
      target_columns: ['id'],
    };

    expect(fks('public.order_items')).toEqual([orderItemsFk]);
    expect(fks('public.orders')).toEqual([orderItemsFk]);
    expect(fks('public.orders_p0')).toBeUndefined();
    expect(fks('public.orders_p1')).toBeUndefined();

    expect(fks('public.events')).toEqual([eventsFk]);
    expect(fks('public.users')).toEqual([eventsFk]);
    expect(fks('public.events_2025')).toEqual([partitionFk]);
    expect(fks('public.tags')).toEqual([partitionFk]);
    expect(fks('public.events_2026')).toBeUndefined();
  });

  test('partitions are marked with their immediate parent', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table events (
        region text,
        created_at date
      ) partition by range (created_at);
      create table events_2025 partition of events
        for values from ('2025-01-01') to ('2026-01-01')
        partition by list (region);
      create table events_2025_eu partition of events_2025
        for values in ('eu');
      create schema archive;
      create table archive.events_2024 partition of events
        for values from ('2024-01-01') to ('2025-01-01');

      create table logs (
        id int
      );
      create table logs_2025 () inherits (logs);
    `);

    for (const verbose of [false, true]) {
      const result = await callTool({
        name: 'list_tables',
        arguments: {
          project_id: project.id,
          schemas: ['public', 'archive'],
          verbose,
        },
      });

      const partitionOf = (name: string) =>
        result.tables.find((t: { name: string }) => t.name === name)
          .partition_of;

      expect(partitionOf('public.events')).toBeUndefined();
      expect(partitionOf('public.events_2025')).toBe('public.events');
      expect(partitionOf('public.events_2025_eu')).toBe('public.events_2025');
      expect(partitionOf('archive.events_2024')).toBe('public.events');
      expect(partitionOf('public.logs')).toBeUndefined();
      expect(partitionOf('public.logs_2025')).toBeUndefined();
    }
  });

  test('partitioned tables report the rows of their leaf partitions', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table events (
        region text,
        created_at date
      ) partition by range (created_at);
      create table events_2026 partition of events
        for values from ('2026-01-01') to ('2027-01-01');
      create table events_2025 partition of events
        for values from ('2025-01-01') to ('2026-01-01')
        partition by list (region);
      create table events_2025_eu partition of events_2025
        for values in ('eu');
      create table events_2025_us partition of events_2025
        for values in ('us');
      create schema archive;
      create table archive.events_2024 partition of events
        for values from ('2024-01-01') to ('2025-01-01');

      insert into events select 'eu', '2026-06-01' from generate_series(1, 1);
      insert into events select 'eu', '2025-06-01' from generate_series(1, 20);
      insert into events select 'us', '2025-06-01' from generate_series(1, 300);
      insert into events select 'eu', '2024-06-01' from generate_series(1, 4000);

      create table no_partitions (id int) partition by range (id);

      create table customers (id int);
      insert into customers select generate_series(1, 7);

      -- Plain inheritance is not partitioning: logs keeps its own count
      create table logs (id int);
      create table logs_2025 () inherits (logs);
      insert into logs select generate_series(1, 3);
      insert into logs_2025 select generate_series(1, 50);
    `);
    // Set the row estimates once the rows are committed. Like autovacuum, skip
    // the partitioned tables, whose own statistics are therefore never set.
    await project.db.exec(`
      analyze events_2026, events_2025_eu, events_2025_us,
        archive.events_2024, customers, logs, logs_2025;
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
      },
    });

    const rows = Object.fromEntries(
      result.tables.map((t: { name: string; rows: number }) => [t.name, t.rows])
    );

    expect(rows).toEqual({
      // Includes archive.events_2024, whose schema was not requested
      'public.events': 4321,
      'public.events_2026': 1,
      'public.events_2025': 320,
      'public.events_2025_eu': 20,
      'public.events_2025_us': 300,
      'public.no_partitions': 0,
      'public.customers': 7,
      'public.logs': 3,
      'public.logs_2025': 50,
    });
  });

  test('the list_tables query keeps no locks on user tables', async () => {
    const { project } = await createProjectFixture();
    await project.db.exec(`
      create table events (id int) partition by range (id);
      create table events_1 partition of events for values from (0) to (10);
      create table events_2 partition of events for values from (10) to (20);
    `);

    // Locks last until the transaction ends, so they are visible after the query
    const { query, parameters } = listTablesSql(['public']);
    const locked = await project.db.transaction(async (tx) => {
      await tx.query(query, parameters);
      const { rows } = await tx.query<{ name: string }>(`
        select c.relname as name
        from pg_locks l
        join pg_class c on c.oid = l.relation
        where c.relnamespace = 'public'::regnamespace
        order by 1
      `);
      return rows.map(({ name }) => name);
    });

    expect(locked).toEqual([]);
  });

  test('list_tables advisory skips tables the anon and authenticated roles cannot reach', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create role anon;
      create role authenticated;
      create table public.exposed (id serial primary key);
      create table public.revoked (id serial primary key);
      create schema private;
      create table private.audit_log (id serial primary key);
      grant select on public.exposed to anon;
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: [],
      },
    });

    expect(result.tables).toHaveLength(3);
    expect(result.advisory.message).toContain('1 table(s)');
    expect(result.advisory.remediation_sql).toBe(
      'ALTER TABLE "public"."exposed" ENABLE ROW LEVEL SECURITY;'
    );
  });

  test('list_tables advisory keeps tables the anon role reaches through a column grant', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create role anon;
      create role authenticated;
      create table public.profiles (id serial primary key, email text);
      grant select (email) on public.profiles to anon;
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
      },
    });

    expect(result.advisory.remediation_sql).toBe(
      'ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;'
    );
  });

  test('list_tables omits advisory when no RLS-disabled table is reachable', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create role anon;
      create role authenticated;
      create schema private;
      create table private.audit_log (id serial primary key);
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['private'],
      },
    });

    expect(result.tables[0].rls_enabled).toBe(false);
    expect(result.advisory).toBeUndefined();
  });

  test('list_tables still returns tables and the full advisory when the reachability check fails', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create role anon;
      create role authenticated;
      create table public.exposed (id serial primary key);
      create table public.revoked (id serial primary key);
      grant select on public.exposed to anon;
    `);

    let failedChecks = 0;
    harness.mockServer?.use(
      http.post<{ projectId: string }, { query: string }>(
        `${API_URL}/v1/projects/:projectId/database/query`,
        async ({ request }) => {
          const { query } = await request.clone().json();
          // Returning nothing passes the table query to the default handler.
          if (!query.includes("'authenticated'")) return;
          failedChecks++;
          return HttpResponse.json(
            { message: 'Query read timeout' },
            { status: 500 }
          );
        }
      )
    );

    const result = await callTool({
      name: 'list_tables',
      arguments: { project_id: project.id, schemas: ['public'] },
    });

    expect(failedChecks).toBe(1);
    expect(result.tables).toHaveLength(2);
    expect(result.advisory.remediation_sql).toBe(
      'ALTER TABLE "public"."exposed" ENABLE ROW LEVEL SECURITY;\nALTER TABLE "public"."revoked" ENABLE ROW LEVEL SECURITY;'
    );
  });

  test('list_tables omits advisory when all tables have RLS enabled', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec(`
      create table test (id serial primary key);
      alter table test enable row level security;
    `);

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['public'],
      },
    });

    expect(result.tables[0].rls_enabled).toBe(true);
    expect(result.advisory).toBeUndefined();
  });

  test('cannot apply migration in read-only mode', async () => {
    const { callTool } = await setup({ readOnly: true });

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const name = 'test-migration';
    const query =
      'create table test (id integer generated always as identity primary key)';

    const resultPromise = callTool({
      name: 'apply_migration',
      arguments: {
        project_id: project.id,
        name,
        query,
      },
    });

    await expect(resultPromise).rejects.toThrow(
      'Cannot apply migration in read-only mode.'
    );
  });

  test('list tables only under a specific schema', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec('create schema test;');
    await project.db.exec(
      'create table public.test_1 (id serial primary key);'
    );
    await project.db.exec('create table test.test_2 (id serial primary key);');

    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: ['test'],
      },
    });

    expect(result.tables).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'test.test_2' })])
    );
    expect(result.tables).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'public.test_1' }),
      ])
    );
  });

  test('listing all tables excludes system schemas', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    await project.db.exec('create schema test;');
    await project.db.exec(
      'create table public.test_1 (id serial primary key);'
    );
    await project.db.exec('create table test.test_2 (id serial primary key);');

    // PGlite has no TimescaleDB, so create a table in its internal schema;
    // without one, asserting that schema is absent would pass vacuously.
    await project.db.exec('create schema _timescaledb_internal;');
    await project.db.exec(
      'create table _timescaledb_internal.test_3 (id serial primary key);'
    );

    // Omitting `schemas` defaults to ["public"]; an empty array lists every
    // schema except the system schemas, which is the path under test.
    const result = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: [],
      },
    });

    // `list_tables` returns `{ tables }`, and each table's schema is part of
    // its qualified `name` (e.g. `public.test_1`), so assert on those names.
    const tableNames: string[] = result.tables.map(
      (table: { name: string }) => table.name
    );

    // Guard against a vacuous pass: user tables from every schema are listed.
    expect(tableNames).toEqual(
      expect.arrayContaining(['public.test_1', 'test.test_2'])
    );

    // `list_tables` only selects ordinary and partitioned tables, so TOAST
    // tables never appear and the `pg_toast` check below cannot fail.
    for (const schema of [
      'pg_catalog',
      'information_schema',
      'pg_toast',
      '_timescaledb_internal',
    ]) {
      expect(
        tableNames.filter((name) => name.startsWith(`${schema}.`))
      ).toEqual([]);
    }
  });

  test('list_tables is not vulnerable to SQL injection via schemas parameter', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'SQLi Org', allowed_release_channels: ['ga'] },
      project: { name: 'SQLi Project', region: 'us-east-1' },
    });

    // Attempt SQL injection via schemas parameter using payload from HackerOne report
    // This payload attempts to break out of the string and inject a division by zero expression
    // Reference: https://linear.app/supabase/issue/AI-139
    const maliciousSchema = "public') OR (SELECT 1)=1/0--";

    // With proper parameterization, this should NOT throw "division by zero" error
    // The literal schema name doesn't exist, so it should return empty array
    // WITHOUT parameterization, this would throw: "division by zero" error
    const maliciousResult = await callTool({
      name: 'list_tables',
      arguments: {
        project_id: project.id,
        schemas: [maliciousSchema],
      },
    });

    // Should return empty array without errors, proving the SQL injection was prevented
    expect(maliciousResult.tables).toEqual([]);
  });

  test('list extensions', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const result = await callTool({
      name: 'list_extensions',
      arguments: {
        project_id: project.id,
      },
    });

    expect(result.extensions).toMatchInlineSnapshot(`
      [
        {
          "comment": "PL/pgSQL procedural language",
          "default_version": "1.0",
          "installed_version": "1.0",
          "name": "plpgsql",
          "schema": "pg_catalog",
        },
      ]
    `);
  });

  const projectScopedDbTools = [
    {
      tool: 'execute_sql',
      method: 'post',
      endpoint: '/v1/projects/:projectId/database/query',
      args: (projectId: string) => ({
        project_id: projectId,
        query: 'select 1;',
      }),
    },
    {
      tool: 'list_tables',
      method: 'post',
      endpoint: '/v1/projects/:projectId/database/query',
      args: (projectId: string) => ({ project_id: projectId }),
    },
    {
      tool: 'list_extensions',
      method: 'post',
      endpoint: '/v1/projects/:projectId/database/query',
      args: (projectId: string) => ({ project_id: projectId }),
    },
    {
      tool: 'list_migrations',
      method: 'get',
      endpoint: '/v1/projects/:projectId/database/migrations',
      args: (projectId: string) => ({ project_id: projectId }),
    },
    {
      tool: 'apply_migration',
      method: 'post',
      endpoint: '/v1/projects/:projectId/database/migrations',
      args: (projectId: string) => ({
        project_id: projectId,
        name: 'test-migration',
        query: 'select 1;',
      }),
    },
  ] as const;

  test.each(projectScopedDbTools)(
    'permission denied for $tool suggests checking organization',
    async ({ tool, method, endpoint, args }) => {
      const { callTool } = await setup();

      const { project } = await createProjectFixture({
        organization: { name: 'My Org', allowed_release_channels: ['ga'] },
        project: { name: 'Project 1', region: 'us-east-1' },
      });

      harness.mockServer?.use(
        http[method](`${API_URL}${endpoint}`, () =>
          HttpResponse.json(
            { message: 'You do not have permission to perform this action' },
            { status: 403 }
          )
        )
      );

      const resultPromise = callTool({
        name: tool,
        arguments: args(project.id),
      });

      await expect(resultPromise).rejects.toThrow(
        `You do not have permission to perform this action. Access to project '${project.id}' was denied. If this project exists, your access token may be scoped to a different organization: re-authenticate with the MCP server and select the organization that owns this project.`
      );
    }
  );

  test('permission denied with no upstream message falls back to a generic prefix', async () => {
    const { callTool } = await setup();

    const { organization: org, project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    // A 403 whose body has no `message` field (the missing-message wrong-org
    // case) falls back to the generic prefix.
    harness.mockServer?.use(
      http.post(`${API_URL}/v1/projects/:projectId/database/query`, () =>
        HttpResponse.json({}, { status: 403 })
      )
    );

    const executeSqlPromise = callTool({
      name: 'execute_sql',
      arguments: {
        project_id: project.id,
        query: 'select 1;',
      },
    });

    await expect(executeSqlPromise).rejects.toThrow(
      `Failed to execute SQL query. Access to project '${project.id}' was denied. If this project exists, your access token may be scoped to a different organization: re-authenticate with the MCP server and select the organization that owns this project.`
    );
  });

  // Real Management API body for a ref that fails zProjectRef (AI-1425).
  const malformedRefMessage = 'ref: ref must be exactly 20 characters long';
  const malformedRefHint =
    "Copy the ref exactly as returned by list_projects (id) or list_branches (project_ref), depending on whether you're working with the main project or a branch; do not retype or shorten it.";

  test.each([
    ...projectScopedDbTools.filter(({ tool }) =>
      ['execute_sql', 'apply_migration'].includes(tool)
    ),
    {
      tool: 'get_project',
      method: 'get',
      endpoint: '/v1/projects/:projectId',
      args: (projectId: string) => ({ id: projectId }),
    },
  ] as const)(
    'malformed ref for $tool tells the agent to re-copy it',
    async ({ tool, method, endpoint, args }) => {
      const { callTool } = await setup();

      harness.mockServer?.use(
        http[method](`${API_URL}${endpoint}`, () =>
          HttpResponse.json({ message: malformedRefMessage }, { status: 400 })
        )
      );

      await expect(
        callTool({ name: tool, arguments: args('abcdefghijklmnopqrs') })
      ).rejects.toThrow(`${malformedRefMessage}. ${malformedRefHint}`);
    }
  );

  test('other 400 errors are not given the ref hint', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    harness.mockServer?.use(
      http.post(`${API_URL}/v1/projects/:projectId/database/query`, () =>
        HttpResponse.json(
          { message: 'query: Invalid input: expected string' },
          { status: 400 }
        )
      )
    );

    const error = await callTool({
      name: 'execute_sql',
      arguments: { project_id: project.id, query: 'select 1;' },
    }).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(malformedRefHint);
  });

  test('invalid sql for apply_migration', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const name = 'test-migration';
    const query = 'invalid sql';

    const applyMigrationPromise = callTool({
      name: 'apply_migration',
      arguments: {
        project_id: project.id,
        name,
        query,
      },
    });

    await expect(applyMigrationPromise).rejects.toThrow(
      'syntax error at or near "invalid"'
    );
  });

  test('invalid sql for execute_sql', async () => {
    const { callTool } = await setup();

    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });

    const query = 'invalid sql';

    const executeSqlPromise = callTool({
      name: 'execute_sql',
      arguments: {
        project_id: project.id,
        query,
      },
    });

    await expect(executeSqlPromise).rejects.toThrow(
      'syntax error at or near "invalid"'
    );
  });
  async function createActiveProject() {
    const { project } = await createProjectFixture({
      organization: { name: 'My Org', allowed_release_channels: ['ga'] },
      project: { name: 'Project 1', region: 'us-east-1' },
    });
    return project;
  }

  describe('execute_sql destructive confirmation via elicitation', () => {
    test.each(['execute_sql', 'apply_migration'] as const)(
      '%s accepted retry executes original SQL when classification is unavailable',
      async (tool) => {
        const { client, platform } = await setupModern({
          clientCapabilities: FORM_CAPABLE,
        });
        const query = '-- preserve this comment\nDROP TABLE films;';
        const args = {
          project_id: 'test-project',
          query,
          ...(tool === 'apply_migration' && { name: 'drop_films' }),
        };
        const executeSql = vi
          .spyOn(platform.database!, 'executeSql')
          .mockResolvedValue([]);
        const applyMigration = vi
          .spyOn(platform.database!, 'applyMigration')
          .mockResolvedValue(undefined);
        const originalClassify = destructiveSql.isDestructiveSql;
        const classify = vi.spyOn(destructiveSql, 'isDestructiveSql');
        try {
          classify.mockImplementation(() => {
            throw new Error('classification unavailable');
          });
          const initialFailure = await callModernTool(client, {
            name: tool,
            arguments: args,
          });
          expect(initialFailure).toMatchObject({ isError: true });
          expect(isInputRequiredResult(initialFailure)).toBe(false);
          expect(executeSql).not.toHaveBeenCalled();
          expect(applyMigration).not.toHaveBeenCalled();
          classify.mockImplementation(originalClassify);

          const first = await callModernTool(client, {
            name: tool,
            arguments: args,
          });
          if (!isInputRequiredResult(first)) {
            throw new Error('expected an issued SQL confirmation');
          }
          expect(executeSql).not.toHaveBeenCalled();
          expect(applyMigration).not.toHaveBeenCalled();
          classify.mockImplementation(() => {
            throw new Error('classification unavailable');
          });
          for (const action of [undefined, 'decline', 'cancel'] as const) {
            const unaccepted = await callModernTool(client, {
              name: tool,
              arguments: args,
              requestState: first.requestState,
              ...(action && {
                inputResponses: {
                  confirm_destructive: { action },
                },
              }),
            });
            if (action === undefined) {
              // An unanswered resend retains classification failure precedence.
              expect(unaccepted).toMatchObject({ isError: true });
            } else {
              // A decline or cancel is final, so nothing classifies the SQL
              // again and the failure never reaches the client.
              expect(isInputRequiredResult(unaccepted)).toBe(false);
              expect((unaccepted as CallToolResult).isError).not.toBe(true);
              expect(unaccepted).toMatchObject({
                structuredContent: {
                  status: action === 'decline' ? 'declined' : 'cancelled',
                },
              });
            }
            expect(executeSql).not.toHaveBeenCalled();
            expect(applyMigration).not.toHaveBeenCalled();
          }

          const accepted = await callModernTool(client, {
            name: tool,
            arguments: args,
            requestState: first.requestState,
            inputResponses: {
              confirm_destructive: { action: 'accept', content: {} },
            },
          });
          expect(isInputRequiredResult(accepted)).toBe(false);
          expect((accepted as CallToolResult).isError).not.toBe(true);
          if (tool === 'execute_sql') {
            expect(executeSql).toHaveBeenCalledWith(
              'test-project',
              expect.objectContaining({ query })
            );
            expect(applyMigration).not.toHaveBeenCalled();
          } else {
            expect(applyMigration).toHaveBeenCalledWith('test-project', {
              name: 'drop_films',
              query,
            });
            expect((accepted as CallToolResult).content).toContainEqual({
              type: 'text',
              text: JSON.stringify({ success: true }),
            });
            expect(executeSql).not.toHaveBeenCalled();
          }
        } finally {
          classify.mockRestore();
          await client.close();
        }
      }
    );

    test('form-capable client: non-destructive SQL runs without elicitation', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
      });
      const project = await createActiveProject();
      const executeSql = vi.spyOn(platform.database!, 'executeSql');

      await client.callTool({
        name: 'execute_sql',
        arguments: { project_id: project.id, query: 'select 1' },
      });

      expect(executeSql).toHaveBeenCalledOnce();
    });

    test.each([
      ['execute_sql', 'apply_migration'],
      ['apply_migration', 'execute_sql'],
    ] as const)(
      'form-capable client: only $enabledTool elicits when the other SQL tool is disabled',
      async (enabledTool, disabledTool) => {
        const { client, platform } = await setupModern({
          clientCapabilities: FORM_CAPABLE,
          elicitation: {
            requestState: ELICITATION_REQUEST_STATE,
            confirmation: {
              ...COST_CONFIRMATION,
              enabledTools: [enabledTool],
            },
          },
          elicitationAction: 'decline',
        });
        const project = await createActiveProject();
        await project.db.exec('create table films (id int)');
        const executeSql = vi.spyOn(platform.database!, 'executeSql');
        const applyMigration = vi.spyOn(platform.database!, 'applyMigration');
        const toolCalls = {
          execute_sql: {
            name: 'execute_sql',
            arguments: {
              project_id: project.id,
              query: 'drop table films;',
            },
          },
          apply_migration: {
            name: 'apply_migration',
            arguments: {
              project_id: project.id,
              name: 'drop_films',
              query: 'drop table films;',
            },
          },
        } satisfies Record<
          'execute_sql' | 'apply_migration',
          CallToolRequestParams
        >;
        const operations = {
          execute_sql: executeSql,
          apply_migration: applyMigration,
        };

        const enabledResult = await client.callTool(toolCalls[enabledTool]);

        // Regression: the decline message is missing from either result
        // channel, or names the other SQL tool.
        expectTerminalResult(
          enabledResult,
          'declined',
          {
            execute_sql: 'SQL execution was declined.',
            apply_migration: 'Migration was declined.',
          }[enabledTool]
        );
        expect(operations[enabledTool]).not.toHaveBeenCalled();

        await client.callTool(toolCalls[disabledTool]);

        expect(operations[disabledTool]).toHaveBeenCalledOnce();
      }
    );

    test('form-capable client: accept runs destructive SQL exactly once', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
        elicitationAction: 'accept',
      });
      const project = await createActiveProject();
      await project.db.exec('create table films (id int)');
      const executeSql = vi.spyOn(platform.database!, 'executeSql');

      const result = await client.callTool({
        name: 'execute_sql',
        arguments: { project_id: project.id, query: 'drop table films;' },
      });

      expect(executeSql).toHaveBeenCalledOnce();
      expect(result.isError).toBeFalsy();
    });

    test('form-capable client: decline does not run the SQL', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
        elicitationAction: 'decline',
      });
      const project = await createActiveProject();
      const executeSql = vi.spyOn(platform.database!, 'executeSql');

      const result = await client.callTool({
        name: 'execute_sql',
        arguments: { project_id: project.id, query: 'drop table films;' },
      });

      // Regression: the decline message is missing from either result channel.
      expectTerminalResult(result, 'declined', 'SQL execution was declined.');
      expect(executeSql).not.toHaveBeenCalled();
    });

    test('form-capable client: only EXPLAIN ANALYZE elicits', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
        elicitationAction: 'decline',
      });
      const project = await createActiveProject();
      await project.db.exec('create table films (id int)');
      const executeSql = vi.spyOn(platform.database!, 'executeSql');

      // A declined elicitation would end the call before execution.
      const explain = await client.callTool({
        name: 'execute_sql',
        arguments: {
          project_id: project.id,
          query:
            "EXPLAIN (ANALYZE FALSE, FORMAT JSON) SELECT '...; DELETE FROM fictional_table_only_in_literal;'::text",
        },
      });
      expect(explain.isError).toBeFalsy();
      expect(executeSql).toHaveBeenCalledOnce();

      const analyze = await client.callTool({
        name: 'execute_sql',
        arguments: {
          project_id: project.id,
          query: 'EXPLAIN ANALYZE DELETE FROM films;',
        },
      });
      expectTerminalResult(analyze, 'declined', 'SQL execution was declined.');
      expect(executeSql).toHaveBeenCalledOnce();
    });

    test('form-capable client: declining bare-column DROP preserves the column and its data', async () => {
      const { client } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
        elicitationAction: 'decline',
      });
      const project = await createActiveProject();
      try {
        await project.db.exec(
          "create table films (id int, title text); insert into films values (1, 'Alien');"
        );

        const result = await client.callTool({
          name: 'execute_sql',
          arguments: {
            project_id: project.id,
            query: 'ALTER TABLE films DROP title;',
          },
        });

        const { rows } = await project.db.query(
          'select to_jsonb(films) as film from films'
        );
        expect(rows).toEqual([{ film: { id: 1, title: 'Alien' } }]);
        // Regression: the decline message is missing from either result channel.
        expectTerminalResult(result, 'declined', 'SQL execution was declined.');
      } finally {
        await client.close();
        await project.destroy();
      }
    });

    test('form-capable client: declining an UPDATE whose only WHERE is in a subquery leaves every row unchanged', async () => {
      const { client } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
        elicitationAction: 'decline',
      });
      const project = await createActiveProject();
      try {
        await project.db.exec(
          'create table films (id int, rating numeric); insert into films values (1, 5), (2, 4);' +
            'create table reviews (film_id int, score numeric); insert into reviews values (1, 1);'
        );

        const result = await client.callTool({
          name: 'execute_sql',
          arguments: {
            project_id: project.id,
            query:
              'update films f set rating = (select avg(score) from reviews r where r.film_id = f.id)',
          },
        });

        // Without a confirmation, both rows are rewritten and film 2 loses its rating.
        const { rows } = await project.db.query(
          'select id, rating::int as rating from films order by id'
        );
        expect(rows).toEqual([
          { id: 1, rating: 5 },
          { id: 2, rating: 4 },
        ]);
        expectTerminalResult(result, 'declined', 'SQL execution was declined.');
      } finally {
        await client.close();
        await project.destroy();
      }
    });

    test('rejects a retry whose query changed since the state was minted', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
      });
      const project = await createActiveProject();
      const executeSql = vi.spyOn(platform.database!, 'executeSql');

      const first = (await callModernTool(client, {
        name: 'execute_sql',
        arguments: {
          project_id: project.id,
          query: 'drop table films;',
        },
      })) as CallToolResult | InputRequiredResult;
      if (!isInputRequiredResult(first)) {
        throw new Error('expected an input_required result');
      }

      const second = (await callModernTool(client, {
        name: 'execute_sql',
        arguments: {
          project_id: project.id,
          query: 'drop table actors;',
        },
        inputResponses: {
          confirm_destructive: { action: 'accept', content: {} },
        },
        requestState: first.requestState,
      })) as CallToolResult | InputRequiredResult;

      if (isInputRequiredResult(second)) {
        throw new Error('expected a CallToolResult');
      }
      // Regression: the mismatch error is missing from either result channel.
      expectTerminalResult(
        second,
        'error',
        'Request state arguments do not match the current arguments.'
      );
      expect(executeSql).not.toHaveBeenCalled();
    });

    test('capability-free client runs destructive SQL without elicitation when confirmation is configured', async () => {
      const platform = createSupabaseApiPlatform({
        accessToken: ACCESS_TOKEN,
        apiUrl: API_URL,
      });
      const executeSql = vi.spyOn(platform.database!, 'executeSql');
      const { client } = await setup({
        platform,
        elicitation: {
          requestState: ELICITATION_REQUEST_STATE,
          confirmation: COST_CONFIRMATION,
        },
      });
      const project = await createActiveProject();

      await client.callTool({
        name: 'execute_sql',
        arguments: { project_id: project.id, query: 'drop table films;' },
      });

      expect(executeSql).toHaveBeenCalledOnce();
    });

    test('read-only server does not elicit for destructive SQL', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
        readOnly: true,
      });
      const project = await createActiveProject();
      const executeSql = vi.spyOn(platform.database!, 'executeSql');

      await client.callTool({
        name: 'execute_sql',
        arguments: { project_id: project.id, query: 'drop table films;' },
      });

      expect(executeSql).toHaveBeenCalledWith(project.id, {
        query: 'drop table films;',
        read_only: true,
      });
    });
  });

  describe('apply_migration destructive confirmation via elicitation', () => {
    test('form-capable client: accept applies the migration exactly once from the signed state', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
        elicitationAction: 'accept',
      });
      const project = await createActiveProject();
      await project.db.exec('create table films (id int)');
      const applyMigration = vi.spyOn(platform.database!, 'applyMigration');

      const result = await client.callTool({
        name: 'apply_migration',
        arguments: {
          project_id: project.id,
          name: 'drop_films',
          query: 'drop table films;',
        },
      });

      expect(applyMigration).toHaveBeenCalledOnce();
      expect(applyMigration).toHaveBeenCalledWith(project.id, {
        name: 'drop_films',
        query: 'drop table films;',
      });
      expect(result.isError).toBeFalsy();
    });

    test('form-capable client: decline does not apply the migration', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
        elicitationAction: 'decline',
      });
      const project = await createActiveProject();
      const applyMigration = vi.spyOn(platform.database!, 'applyMigration');

      const result = await client.callTool({
        name: 'apply_migration',
        arguments: {
          project_id: project.id,
          name: 'drop_films',
          query: 'drop table films;',
        },
      });

      // Regression: the decline message is missing from either result channel.
      expectTerminalResult(result, 'declined', 'Migration was declined.');
      expect(applyMigration).not.toHaveBeenCalled();
    });

    test('rejects a retry whose migration name changed since the state was minted', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
      });
      const project = await createActiveProject();
      const applyMigration = vi.spyOn(platform.database!, 'applyMigration');

      const first = (await callModernTool(client, {
        name: 'apply_migration',
        arguments: {
          project_id: project.id,
          name: 'drop_films',
          query: 'drop table films;',
        },
      })) as CallToolResult | InputRequiredResult;
      if (!isInputRequiredResult(first)) {
        throw new Error('expected an input_required result');
      }

      const second = (await callModernTool(client, {
        name: 'apply_migration',
        arguments: {
          project_id: project.id,
          name: 'drop_actors',
          query: 'drop table films;',
        },
        inputResponses: {
          confirm_destructive: { action: 'accept', content: {} },
        },
        requestState: first.requestState,
      })) as CallToolResult | InputRequiredResult;

      if (isInputRequiredResult(second)) {
        throw new Error('expected a CallToolResult');
      }
      // Regression: the mismatch error is missing from either result channel.
      expectTerminalResult(
        second,
        'error',
        'Request state arguments do not match the current arguments.'
      );
      expect(applyMigration).not.toHaveBeenCalled();
    });

    test('form-capable client: non-destructive migration applies without elicitation', async () => {
      const { client, platform } = await setupModern({
        clientCapabilities: FORM_CAPABLE,
      });
      const project = await createActiveProject();
      const applyMigration = vi.spyOn(platform.database!, 'applyMigration');

      await client.callTool({
        name: 'apply_migration',
        arguments: {
          project_id: project.id,
          name: 'create_films',
          query: 'create table films (id bigint);',
        },
      });

      expect(applyMigration).toHaveBeenCalledOnce();
    });
  });

  describe('list_migrations result limit', () => {
    const utf8Bytes = (text: string) =>
      new TextEncoder().encode(text).byteLength;

    test('returns migrations under the default limit unchanged, with no notice', async () => {
      const { project } = await createProjectFixture();
      project.migrations.push(
        { version: '20240101000000', name: 'init', query: 'select 1' },
        { version: '20250101000000', name: 'second', query: 'select 1' }
      );
      const { callTool } = await setup();

      const result = await callTool({
        name: 'list_migrations',
        arguments: { project_id: project.id },
      });

      expect(result).toEqual({
        migrations: [
          { version: '20240101000000', name: 'init' },
          { version: '20250101000000', name: 'second' },
        ],
      });
      expect(result.notice).toBeUndefined();
    });

    test('caps migrations under the default 50,000-byte limit and keeps the newest migrations first', async () => {
      const { project } = await createProjectFixture();
      for (let i = 1; i <= 900; i++) {
        const version = `20260101${String(i).padStart(6, '0')}`;
        project.migrations.push({
          version,
          name: `migration_${String(i).padStart(4, '0')}_${'x'.repeat(30)}`,
          query: 'select 1',
        });
      }
      const { callTool, client } = await setup();

      const raw = await client.callTool({
        name: 'list_migrations',
        arguments: { project_id: project.id },
      });
      const text = (raw.content[0] as { type: 'text'; text: string }).text;
      expect(text.startsWith('{"notice":"Showing the ')).toBe(true);

      const result = await callTool({
        name: 'list_migrations',
        arguments: { project_id: project.id },
      });

      expect(result.migrations.length).toBeGreaterThan(500);
      expect(result.migrations.length).toBeLessThan(900);
      expect(result.migrations[0].version).toBe('20260101000900');
      expect(result.migrations[1].version).toBe('20260101000899');
      expect(utf8Bytes(JSON.stringify(result.migrations))).toBeLessThanOrEqual(
        50_000
      );
      const nextIndex = 900 - result.migrations.length;
      const nextMigration = {
        version: `20260101${String(nextIndex).padStart(6, '0')}`,
        name: `migration_${String(nextIndex).padStart(4, '0')}_${'x'.repeat(30)}`,
      };
      expect(
        utf8Bytes(JSON.stringify([...result.migrations, nextMigration]))
      ).toBeGreaterThan(50_000);
      expect(result.notice).toBe(
        `Showing the ${result.migrations.length} most recent of 900 migrations (newest first), because the full list is larger than the 50000-byte limit. To inspect older migrations, query supabase_migrations.schema_migrations with execute_sql using ORDER BY version DESC, LIMIT, and OFFSET.`
      );
    });

    test('honors custom limit, Infinity, project-scoped servers, and modern HTTP without result _meta', async () => {
      const { project } = await createProjectFixture();
      for (let i = 1; i <= 10; i++) {
        project.migrations.push({
          version: `20260101${String(i).padStart(6, '0')}`,
          name: `mig_${i}_${'a'.repeat(40)}`,
          query: 'select 1',
        });
      }

      const { callTool: callScoped } = await setup({
        projectId: project.id,
        listMigrationsMaxResultBytes: 250,
      });
      const cut = await callScoped({
        name: 'list_migrations',
        arguments: {},
      });
      expect(cut.migrations).toHaveLength(2);
      expect(cut.migrations.map((m: { version: string }) => m.version)).toEqual(
        ['20260101000010', '20260101000009']
      );
      expect(cut.notice).toContain(
        'Showing the 2 most recent of 10 migrations'
      );

      const { callTool: callUnlimited } = await setup({
        listMigrationsMaxResultBytes: Number.POSITIVE_INFINITY,
      });
      const full = await callUnlimited({
        name: 'list_migrations',
        arguments: { project_id: project.id },
      });
      expect(full.migrations).toHaveLength(10);
      expect(full.notice).toBeUndefined();

      const { client: modernClient } = await setupModern({
        listMigrationsMaxResultBytes: 250,
      });
      const modernResult = (await callModernTool(modernClient, {
        name: 'list_migrations',
        arguments: { project_id: project.id },
      })) as CallToolResult;
      expect(
        Object.keys(modernResult._meta ?? {}).filter(
          (k) => !k.startsWith('io.modelcontextprotocol/')
        )
      ).toEqual([]);
      const parsedModern = JSON.parse(
        (modernResult.content[0] as { type: 'text'; text: string }).text
      );
      expect(parsedModern.migrations).toHaveLength(2);
      expect(parsedModern.notice).toContain('250-byte limit');
    });

    test.each([0, -1, 1.5, Number.NaN, Number.NEGATIVE_INFINITY])(
      'rejects listMigrationsMaxResultBytes %s',
      async (listMigrationsMaxResultBytes) => {
        await expect(setup({ listMigrationsMaxResultBytes })).rejects.toThrow(
          'listMigrationsMaxResultBytes must be a positive integer or Infinity'
        );
      }
    );
  });

  describe('verbose list_tables result limit', () => {
    const utf8Bytes = (text: string) =>
      new TextEncoder().encode(text).byteLength;

    test('never caps compact list_tables (verbose: false) even when listTablesMaxResultBytes is tiny', async () => {
      const { project } = await createProjectFixture();
      await project.db.exec(`
        create table public.alpha (id int primary key, note text);
        create table public.beta (id int primary key, note text);
        create table public.gamma (id int primary key, note text);
      `);

      const { callTool } = await setup({ listTablesMaxResultBytes: 80 });
      const compact = await callTool({
        name: 'list_tables',
        arguments: {
          project_id: project.id,
          schemas: ['public'],
          verbose: false,
        },
      });

      expect(compact.tables).toHaveLength(3);
      expect(compact.notice).toBeUndefined();
    });

    test('caps verbose list_tables deterministically by (schema, name) while still computing RLS advisory across omitted tables', async () => {
      const { project } = await createProjectFixture();
      await project.db.exec(`
        create table public.z_unprotected (
          id int primary key,
          col_a text not null default 'hello',
          col_b text,
          col_c integer
        );
        create table public.a_protected (
          id int primary key,
          col_a text not null,
          col_b text,
          col_c integer
        );
        alter table public.a_protected enable row level security;
      `);

      const { callTool: callFull } = await setup({
        listTablesMaxResultBytes: Number.POSITIVE_INFINITY,
      });
      const full = await callFull({
        name: 'list_tables',
        arguments: {
          project_id: project.id,
          schemas: ['public'],
          verbose: true,
        },
      });
      const aProtectedVerbose = full.tables.find(
        (t: { name: string }) => t.name === 'public.a_protected'
      );
      const oneTableBudget = utf8Bytes(JSON.stringify([aProtectedVerbose]));

      const { callTool, client } = await setup({
        listTablesMaxResultBytes: oneTableBudget,
      });
      const raw = await client.callTool({
        name: 'list_tables',
        arguments: {
          project_id: project.id,
          schemas: ['public'],
          verbose: true,
        },
      });
      const rawText = (raw.content[0] as { type: 'text'; text: string }).text;
      expect(rawText.startsWith('{"notice":"Showing 1 of 2 tables')).toBe(true);

      const capped = await callTool({
        name: 'list_tables',
        arguments: {
          project_id: project.id,
          schemas: ['public'],
          verbose: true,
        },
      });

      expect(capped.tables).toHaveLength(1);
      expect(capped.tables[0].name).toBe('public.a_protected');
      expect(capped.tables[0].columns).toHaveLength(4);
      expect(utf8Bytes(JSON.stringify(capped.tables))).toBeLessThanOrEqual(
        oneTableBudget
      );
      expect(capped.notice).toBe(
        `Showing 1 of 2 tables in verbose mode, because the full result is larger than the ${oneTableBudget}-byte limit. Call list_tables with verbose set to false to list all table names, pass specific schemas to narrow the query, or inspect specific tables' columns and constraints with execute_sql.`
      );
      expect(capped.advisory).toBeDefined();
      expect(capped.advisory.id).toBe('rls_disabled');
      expect(capped.advisory.remediation_sql).toBe(
        'ALTER TABLE "public"."z_unprotected" ENABLE ROW LEVEL SECURITY;'
      );
    });

    test('falls back to compact summary when table 1 alone exceeds the verbose byte limit', async () => {
      const { project } = await createProjectFixture();
      const cols = Array.from(
        { length: 25 },
        (_, i) => `col_${i} text default 'val_${i}'`
      ).join(', ');
      await project.db.exec(
        `create table public.wide_table (id int primary key, ${cols});`
      );

      const { callTool } = await setup({ listTablesMaxResultBytes: 200 });
      const result = await callTool({
        name: 'list_tables',
        arguments: {
          project_id: project.id,
          schemas: ['public'],
          verbose: true,
        },
      });

      expect(result.tables).toEqual([
        {
          name: 'public.wide_table',
          rls_enabled: false,
          rows: 0,
        },
      ]);
      expect(result.notice).toContain(
        'Showing compact summary only for table 1 of 1'
      );
    });

    test('keeps tools/list identical and validates through @ai-sdk/mcp createToolSchemas (both current and pre-notice schemas)', async () => {
      const { createMCPClient } = await import('@ai-sdk/mcp');
      const { StreamTransport } = await import('@supabase/mcp-utils');
      const { createSupabaseMcpServer, createToolSchemas } = await import(
        './index.js'
      );

      const { project } = await createProjectFixture();
      await project.db.exec(`
        create table public.t1 (id int primary key, a text, b text);
        create table public.t2 (id int primary key, a text, b text);
      `);
      project.migrations.push(
        {
          version: '20250101000000',
          name: `first_${'x'.repeat(60)}`,
          query: 'select 1',
        },
        {
          version: '20260101000000',
          name: `second_${'x'.repeat(60)}`,
          query: 'select 1',
        }
      );

      const { client: defaultClient } = await setup();
      const { client: customClient } = await setup({
        listTablesMaxResultBytes: 250,
        listMigrationsMaxResultBytes: 120,
      });
      expect(await customClient.listTools()).toEqual(
        await defaultClient.listTools()
      );

      const shutdown = new AbortController();
      const pipeOptions = {
        signal: shutdown.signal,
        preventAbort: true,
        preventCancel: true,
      };
      const clientTransport = new StreamTransport();
      const serverTransport = new StreamTransport();
      const pipes = [
        clientTransport.readable
          .pipeTo(serverTransport.writable, pipeOptions)
          .catch(() => {}),
        serverTransport.readable
          .pipeTo(clientTransport.writable, pipeOptions)
          .catch(() => {}),
      ];

      const server = createSupabaseMcpServer({
        platform: createSupabaseApiPlatform({
          apiUrl: API_URL,
          accessToken: ACCESS_TOKEN,
        }),
        projectId: project.id,
        listTablesMaxResultBytes: 250,
        listMigrationsMaxResultBytes: 120,
      });
      await server.connect(serverTransport);

      const aiClient = await createMCPClient({
        name: MCP_CLIENT_NAME,
        version: MCP_CLIENT_VERSION,
        transport: clientTransport,
      });
      try {
        const unwrapStaticOutput = <T extends object>(
          value: T | AsyncIterable<T>
        ): T => {
          if (Symbol.asyncIterator in value) {
            throw new Error('expected resolved MCP tool output');
          }
          return value;
        };

        const currentSchemas = createToolSchemas({
          features: ['database'],
          projectScoped: true,
        });
        const tools = await aiClient.tools({ schemas: currentSchemas });

        const tablesOut = unwrapStaticOutput(
          await tools.list_tables.execute(
            { schemas: ['public'], verbose: true },
            { toolCallId: 'tc-1', messages: [] }
          )
        );
        expect(tablesOut.notice).toContain('250-byte limit');
        expect(tablesOut.tables).toHaveLength(1);

        const migrationsOut = unwrapStaticOutput(
          await tools.list_migrations.execute(
            {},
            { toolCallId: 'tc-2', messages: [] }
          )
        );
        expect(migrationsOut.notice).toContain('120-byte limit');
        expect(migrationsOut.migrations).toHaveLength(1);
        expect(migrationsOut.migrations[0]!.version).toBe('20260101000000');

        const legacySchemas = {
          list_migrations: {
            inputSchema: currentSchemas.list_migrations.inputSchema,
            outputSchema: currentSchemas.list_migrations.outputSchema.omit({
              notice: true,
            }),
          },
        };
        const legacyTools = await aiClient.tools({ schemas: legacySchemas });
        const legacyOut = unwrapStaticOutput(
          await legacyTools.list_migrations.execute(
            {},
            { toolCallId: 'tc-3', messages: [] }
          )
        );
        expect(legacyOut.migrations).toHaveLength(1);
      } finally {
        shutdown.abort();
        await Promise.all(pipes);
        await aiClient.close();
        await server.close();
        await clientTransport.close();
        await serverTransport.close();
      }
    });

    test.each([0, -1, 1.5, Number.NaN, Number.NEGATIVE_INFINITY])(
      'rejects listTablesMaxResultBytes %s',
      async (listTablesMaxResultBytes) => {
        await expect(setup({ listTablesMaxResultBytes })).rejects.toThrow(
          'listTablesMaxResultBytes must be a positive integer or Infinity'
        );
      }
    );
  });
});
