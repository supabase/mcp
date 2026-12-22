import {
  type CallToolResult,
  isInputRequiredResult,
  type Client,
} from '@modelcontextprotocol/client';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { API_URL, createProjectFixture } from '../test/mocks.js';
import { callModernTool, createServerHarness } from '../test/server-harness.js';
import { DASHBOARD_URL_META_KEY, VIEW_DATA_META_KEY } from './apps/index.js';
import type {
  Issue,
  IssuesPage,
  ShowIssuesViewData,
} from './apps/show-issues.js';
import type { IssuesResult } from './issues.js';
import type { SupabasePlatform } from './platform/types.js';
import { APPS_CLIENT_CAPABILITIES } from '../test/apps-fixtures.js';

const harness = createServerHarness();

beforeEach(() => harness.reset());
afterEach(() => harness.close());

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
        text: 'Opened the issues view for the user. It lists 2 issues. The user can already see and select issues in the view; wait for them to pick issues or ask before calling get_issues.',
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
      'Opened the issues view for the user. It lists 0 issues. The user can already see and select issues in the view; wait for them to pick issues or ask before calling get_issues.'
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
      'Opened the issues view for the user. It lists 1 issue. Partial: the health check could not be read, so its issues are not counted. The user can already see and select issues in the view; wait for them to pick issues or ask before calling get_issues.'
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
      'Opened the issues view for the user. It lists 0 issues. The user can already see and select issues in the view; wait for them to pick issues or ask before calling get_issues.'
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
    ['empty', ''],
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
      category: 'performance',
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
      category: 'security',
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

  test('get_issues and app_get_issue sort and cap affected objects by code unit, not locale', async () => {
    const cacheKeys = [
      ...Array.from(
        { length: 19 },
        (_, i) => `item_${String(i).padStart(3, '0')}`
      ),
      'item_a1',
      'item_a_2',
      'item_b0',
      'item_b1',
      'item_b2',
      'item_b3',
    ];
    harness.mockServer?.use(
      http.get(`${API_URL}/v1/projects/:projectId/advisors/security`, () =>
        HttpResponse.json({
          lints: cacheKeys.map((cache_key) => ({
            name: 'ordered_findings',
            title: 'Ordered findings',
            description: 'Description',
            detail: `Finding ${cache_key}`,
            level: 'WARN',
            cache_key,
          })),
        })
      ),
      http.post(`${API_URL}/v2/projects/:projectId/advisors/run`, () =>
        HttpResponse.json({
          data: { type: 'project_advisors', attributes: { lints: [] } },
        })
      )
    );
    const { project } = await createProjectFixture();
    const { client } = await setupApps();
    const expectedAffected = [...cacheKeys.slice(0, 19), 'item_a1'];

    const allResult = await callView(client, 'get_issues', {
      project_id: project.id,
      type: 'security',
    });
    expect(allResult.isError).toBeFalsy();
    const { issues } = JSON.parse(textOf(allResult)) as IssuesResult;
    expect(
      issues
        .find(({ id }) => id === 'ordered_findings')
        ?.affected.map(({ id }) => id)
    ).toEqual(expectedAffected);

    const detailResult = await callView(client, 'app_get_issue', {
      project_id: project.id,
      id: 'ordered_findings',
      category: 'security',
    });
    expect(detailResult.isError).toBeFalsy();
    const issue = JSON.parse(textOf(detailResult)) as Issue;
    expect(issue.affected_count).toBe(cacheKeys.length);
    expect(issue.affected.map(({ id }) => id)).toEqual(expectedAffected);
  });

  test("app_get_issue reads only the category's check", async () => {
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
      category: 'security',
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
      category: 'health',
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
      category: 'security',
    });
    expect(result.isError).toBeFalsy();
    expect((JSON.parse(textOf(result)) as Issue).id).toBe('only_check');
  });
});
