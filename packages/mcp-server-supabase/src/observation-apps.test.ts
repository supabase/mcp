import {
  isInputRequiredResult,
  type ClientCapabilities,
} from '@modelcontextprotocol/client';
import {
  EXTENSION_ID,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  DASHBOARD_URL_META_KEY,
  VIEW_DATA_META_KEY,
  VIEW_INSTANCE_ID_META_KEY,
  VIEW_NAME_META_KEY,
} from './apps/index.js';
import type { ShowIssuesViewData } from './apps/show-issues.js';
import type {
  ObservationContext,
  ObservationEnd,
  ObservationFact,
  RequestObserver,
} from './index.js';
import type { SupabasePlatform } from './platform/types.js';
import { API_URL } from '../test/mocks.js';
import { callModernTool, createServerHarness } from '../test/server-harness.js';

const APPS_CAPABILITIES: ClientCapabilities = {
  extensions: {
    [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] },
  },
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Attempt = {
  context: ObservationContext;
  facts: ObservationFact[];
  ends: ObservationEnd[];
};

const harness = createServerHarness();

afterEach(async () => {
  vi.restoreAllMocks();
  await harness.close();
});

function createTestPlatform(overrides?: {
  securityLints?: unknown[];
  performanceLints?: unknown[];
  healthError?: Error;
  rawAdvisorResult?: unknown;
}) {
  const project = {
    id: 'proj_secret_id',
    ref: 'proj_secret_id',
    organization_id: 'org_secret_id',
    organization_slug: 'org-secret-slug',
    name: 'SECRET_PROJECT_NAME',
    status: 'ACTIVE_HEALTHY' as const,
    created_at: '2026-01-01',
    region: 'us-east-1',
  };
  const branch = {
    id: 'branch_secret_id',
    name: 'SECRET_BRANCH_NAME',
    project_ref: 'branch_secret_ref',
    parent_project_ref: project.id,
    is_default: false,
    persistent: false,
    status: 'CREATING_PROJECT' as const,
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
  };

  const securityLints = overrides?.securityLints ?? [
    {
      name: 'rls_disabled_in_public',
      title: 'RLS Disabled in Public',
      description: 'Enable RLS on SECRET_TABLE_NAME.',
      detail: 'Table `public.SECRET_TABLE_NAME` has RLS disabled.',
      level: 'ERROR',
      remediation: 'https://example.com/rls',
      cache_key: 'sec-1',
      metadata: {
        schema: 'public',
        entity: 'SECRET_TABLE_NAME',
        type: 'table',
      },
    },
  ];
  const performanceLints = overrides?.performanceLints ?? [
    {
      name: 'unindexed_foreign_keys',
      title: 'Unindexed foreign keys',
      description: 'Add index on SECRET_COLUMN_NAME.',
      detail: 'Column `SECRET_COLUMN_NAME` is unindexed.',
      level: 'WARN',
      remediation: 'https://example.com/idx',
      cache_key: 'perf-1',
      metadata: { schema: 'public', name: 'SECRET_COLUMN_NAME', type: 'table' },
    },
    {
      name: 'unused_index',
      title: 'Unused index',
      description: 'Drop unused index.',
      detail: 'Index `SECRET_INDEX_NAME` is unused.',
      level: 'INFO',
      remediation: 'https://example.com/unused',
      cache_key: 'perf-2',
      metadata: { schema: 'public', name: 'SECRET_INDEX_NAME', type: 'table' },
    },
  ];

  const platform: SupabasePlatform = {
    account: {
      listOrganizations: vi.fn(async () => []),
      getOrganization: vi.fn(async () => ({
        id: project.organization_id,
        name: 'SECRET_ORG_NAME',
        plan: 'pro' as const,
        allowed_release_channels: [],
        opt_in_tags: [],
      })),
      listProjects: vi.fn(async () => [project]),
      getProject: vi.fn(async () => project),
      createProject: vi.fn(async () => project),
      pauseProject: vi.fn(async () => {}),
      restoreProject: vi.fn(async () => {}),
    },
    branching: {
      createBranch: vi.fn(async () => branch),
      listBranches: vi.fn(async () => []),
      deleteBranch: vi.fn(async () => {}),
      mergeBranch: vi.fn(async () => {}),
      resetBranch: vi.fn(async () => {}),
      rebaseBranch: vi.fn(async () => {}),
    },
    debugging: {
      getLogs: vi.fn(async () => []),
      getSecurityAdvisors: vi.fn(async () =>
        overrides?.rawAdvisorResult !== undefined
          ? overrides.rawAdvisorResult
          : { lints: securityLints }
      ),
      getPerformanceAdvisors: vi.fn(async () => ({ lints: performanceLints })),
      getHealthAdvisors: vi.fn(async () => {
        if (overrides?.healthError) throw overrides.healthError;
        return { lints: [] };
      }),
    },
  };

  return { platform, project, branch };
}

async function setupObserved(
  options: {
    experimentalApps?: boolean;
    capabilities?: ClientCapabilities;
    platform?: SupabasePlatform;
    useApiPlatform?: boolean;
    elicitation?: boolean;
  } = {}
) {
  const attempts: Attempt[] = [];
  const observer: RequestObserver = (context) => {
    const attempt: Attempt = { context, facts: [], ends: [] };
    attempts.push(attempt);
    return {
      record: (fact) => {
        attempt.facts.push(fact);
      },
      end: (end) => {
        attempt.ends.push(end);
      },
    };
  };

  if (options.useApiPlatform) {
    harness.reset();
  }

  const { platform, project } = options.useApiPlatform
    ? {
        platform: undefined,
        project: { id: 'proj_secret_id', organization_id: 'org_secret_id' },
      }
    : options.platform
      ? {
          platform: options.platform,
          project: { id: 'proj_secret_id', organization_id: 'org_secret_id' },
        }
      : createTestPlatform();

  const { client } = await harness.setupModern({
    ...(platform && { platform }),
    experimentalApps: options.experimentalApps ?? true,
    clientCapabilities: options.capabilities ?? APPS_CAPABILITIES,
    observer,
    ...(options.elicitation && {
      elicitation: {
        requestState: { key: 'a'.repeat(32), principal: 'PRIVATE_PRINCIPAL' },
        confirmation: {
          enabledTools: ['create_project'],
          ttlSeconds: 60,
        },
      },
    }),
  });

  return { client, attempts, project };
}

function toolCalls(attempts: Attempt[]) {
  return attempts.filter((a) => a.context.method === 'tools/call');
}

describe('MCP Apps backend telemetry observation', () => {
  test('mints unique view_instance_id and records advisor summary on show_issues', async () => {
    const { platform } = createTestPlatform({
      healthError: new Error('health backend down'),
    });
    const { client, attempts, project } = await setupObserved({ platform });

    const first = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
    });
    const second = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
    });
    if (isInputRequiredResult(first) || isInputRequiredResult(second)) {
      throw new Error('expected CallToolResult');
    }

    const firstId = first._meta?.[VIEW_INSTANCE_ID_META_KEY];
    const secondId = second._meta?.[VIEW_INSTANCE_ID_META_KEY];
    expect(firstId).toEqual(expect.stringMatching(UUID_RE));
    expect(secondId).toEqual(expect.stringMatching(UUID_RE));
    expect(firstId).not.toBe(secondId);

    const showCalls = toolCalls(attempts);
    expect(showCalls).toHaveLength(2);
    expect(showCalls.map((a) => a.context)).toEqual([
      { method: 'tools/call', tool: 'show_issues' },
      { method: 'tools/call', tool: 'show_issues' },
    ]);
    expect(showCalls[0]?.facts).toContainEqual({
      kind: 'mcp_apps_tool_call',
      view: 'issues',
      view_instance_id: firstId,
      apps_enabled: true,
      trigger: 'agent',
    });
    expect(showCalls[0]?.facts).toContainEqual({
      kind: 'mcp_apps_issues',
      total_count: 3,
      error_count: 1,
      warning_count: 1,
      info_count: 1,
      security_count: 1,
      performance_count: 2,
      health_count: 0,
      unavailable_checks: ['health'],
    });
  });

  test('records ui on every app_paginate_issues call that names its view, with or without a cursor', async () => {
    const manyLints = Array.from({ length: 21 }, (_, i) => ({
      name: `sec_${i}`,
      title: `Issue ${i}`,
      description: 'desc',
      detail: 'detail',
      level: 'ERROR',
      remediation: 'https://example.com',
      cache_key: `k-${i}`,
      metadata: { schema: 'public', entity: `t_${i}`, type: 'table' },
    }));
    const { platform } = createTestPlatform({
      securityLints: manyLints,
      performanceLints: [],
    });
    const { client, attempts, project } = await setupObserved({ platform });

    const opened = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
    });
    if (isInputRequiredResult(opened)) throw new Error('expected result');
    const viewData = opened._meta?.[VIEW_DATA_META_KEY] as ShowIssuesViewData;
    expect(viewData.page.next_cursor).toBeTruthy();

    const viewInstanceId = opened._meta?.[VIEW_INSTANCE_ID_META_KEY] as string;
    const refreshed = await callModernTool(client, {
      name: 'app_paginate_issues',
      arguments: { project_id: project.id, type: 'all' },
      _meta: {
        [VIEW_NAME_META_KEY]: 'issues',
        [VIEW_INSTANCE_ID_META_KEY]: viewInstanceId,
      },
    });
    if (isInputRequiredResult(refreshed)) throw new Error('expected result');
    expect(refreshed._meta?.[DASHBOARD_URL_META_KEY]).toBeDefined();
    expect(refreshed._meta?.[VIEW_INSTANCE_ID_META_KEY]).toBeUndefined();

    await callModernTool(client, {
      name: 'app_paginate_issues',
      arguments: {
        project_id: project.id,
        type: 'all',
        cursor: viewData.page.next_cursor!,
      },
      _meta: {
        [VIEW_NAME_META_KEY]: 'issues',
        [VIEW_INSTANCE_ID_META_KEY]: 'not-a-uuid',
      },
    });
    // An empty cursor is a bad cursor, not a first page.
    const emptyCursor = await callModernTool(client, {
      name: 'app_paginate_issues',
      arguments: {
        project_id: project.id,
        type: 'all',
        cursor: '',
      },
      _meta: { [VIEW_NAME_META_KEY]: 'issues' },
    });
    if (isInputRequiredResult(emptyCursor)) throw new Error('expected result');
    expect(emptyCursor.isError).toBe(true);

    const paginateCalls = toolCalls(attempts).slice(1);
    expect(paginateCalls).toHaveLength(3);
    expect(paginateCalls.map((a) => a.context)).toEqual([
      { method: 'tools/call', tool: 'app_paginate_issues' },
      { method: 'tools/call', tool: 'app_paginate_issues' },
      { method: 'tools/call', tool: 'app_paginate_issues' },
    ]);

    expect(paginateCalls[0]?.facts).toEqual([
      {
        kind: 'mcp_apps_tool_call',
        view: 'issues',
        view_instance_id: viewInstanceId,
        apps_enabled: true,
        trigger: 'ui',
      },
      {
        kind: 'mcp_apps_issues',
        total_count: 21,
        error_count: 21,
        warning_count: 0,
        info_count: 0,
        security_count: 21,
        performance_count: 0,
        health_count: 0,
        unavailable_checks: [],
      },
    ]);

    expect(paginateCalls[1]?.facts).toEqual([
      {
        kind: 'mcp_apps_tool_call',
        view: 'issues',
        apps_enabled: true,
        trigger: 'ui',
      },
    ]);

    // The rejected call records the tool call but no issues summary.
    expect(paginateCalls[2]?.facts).toEqual([
      {
        kind: 'mcp_apps_tool_call',
        view: 'issues',
        apps_enabled: true,
        trigger: 'ui',
      },
    ]);
  });

  test('records the app tool call on app_get_issue, with the view instance ID', async () => {
    const { client, attempts, project } = await setupObserved();

    const opened = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
    });
    if (isInputRequiredResult(opened)) throw new Error('expected result');
    const viewInstanceId = opened._meta?.[VIEW_INSTANCE_ID_META_KEY] as string;

    const read = await callModernTool(client, {
      name: 'app_get_issue',
      arguments: {
        project_id: project.id,
        id: 'rls_disabled_in_public',
        category: 'security',
      },
      _meta: {
        [VIEW_NAME_META_KEY]: 'issues',
        [VIEW_INSTANCE_ID_META_KEY]: viewInstanceId,
      },
    });
    if (isInputRequiredResult(read)) throw new Error('expected result');
    expect(read.isError).toBeFalsy();
    // Without a usable view instance ID, the call is still recorded.
    await callModernTool(client, {
      name: 'app_get_issue',
      arguments: {
        project_id: project.id,
        id: 'rls_disabled_in_public',
        category: 'security',
      },
      _meta: {
        [VIEW_NAME_META_KEY]: 'issues',
        [VIEW_INSTANCE_ID_META_KEY]: 'not-a-uuid',
      },
    });

    const [first, second] = toolCalls(attempts).slice(1);
    expect(first?.context).toEqual({
      method: 'tools/call',
      tool: 'app_get_issue',
    });
    expect(second?.context).toEqual({
      method: 'tools/call',
      tool: 'app_get_issue',
    });
    expect(first?.facts).toEqual([
      {
        kind: 'mcp_apps_tool_call',
        view: 'issues',
        view_instance_id: viewInstanceId,
        apps_enabled: true,
        trigger: 'ui',
      },
    ]);
    expect(second?.facts).toEqual([
      {
        kind: 'mcp_apps_tool_call',
        view: 'issues',
        apps_enabled: true,
        trigger: 'ui',
      },
    ]);
    // Payload-free: no object, schema or table name, and no description.
    expect(JSON.stringify([first?.facts, second?.facts])).not.toMatch(
      /SECRET|public|rls_disabled/
    );
  });

  test('records show_query and app_run_query as the query view, and as view tools rather than "other"', async () => {
    const { platform, project } = createTestPlatform();
    const { client, attempts } = await setupObserved({
      platform: {
        ...platform,
        database: {
          executeSql: vi.fn(async () => [{ id: 1 }]),
        } as unknown as SupabasePlatform['database'],
      },
    });

    const opened = await callModernTool(client, {
      name: 'show_query',
      arguments: { project_id: project.id, sql: 'select 1' },
    });
    if (isInputRequiredResult(opened)) throw new Error('expected result');
    const viewInstanceId = opened._meta?.[VIEW_INSTANCE_ID_META_KEY] as string;

    const rerun = await callModernTool(client, {
      name: 'app_run_query',
      arguments: { project_id: project.id, sql: 'select 1' },
      _meta: {
        [VIEW_NAME_META_KEY]: 'query',
        [VIEW_INSTANCE_ID_META_KEY]: viewInstanceId,
      },
    });
    if (isInputRequiredResult(rerun)) throw new Error('expected result');
    expect(rerun.isError).toBeFalsy();

    const [open, run] = toolCalls(attempts);
    expect(open?.context).toEqual({ method: 'tools/call', tool: 'show_query' });
    expect(run?.context).toEqual({
      method: 'tools/call',
      tool: 'app_run_query',
    });
    expect(open?.facts).toContainEqual(
      expect.objectContaining({ kind: 'mcp_apps_tool_call', view: 'query' })
    );
    expect(run?.facts).toEqual([
      {
        kind: 'mcp_apps_tool_call',
        view: 'query',
        view_instance_id: viewInstanceId,
        apps_enabled: true,
        trigger: 'ui',
      },
    ]);
  });

  test('records ui with no view for an app-only tool called without a view name', async () => {
    const { client, attempts, project } = await setupObserved();

    const viewInstanceId = crypto.randomUUID();
    const result = await callModernTool(client, {
      name: 'app_get_issue',
      arguments: {
        project_id: project.id,
        id: 'rls_disabled_in_public',
        category: 'security',
      },
      _meta: { [VIEW_INSTANCE_ID_META_KEY]: viewInstanceId },
    });
    if (isInputRequiredResult(result)) throw new Error('expected result');
    expect(result.isError).toBeFalsy();

    const [call] = toolCalls(attempts);
    expect(call?.facts.filter((f) => f.kind === 'mcp_apps_tool_call')).toEqual([
      {
        kind: 'mcp_apps_tool_call',
        view_instance_id: viewInstanceId,
        apps_enabled: true,
        trigger: 'ui',
      },
    ]);
  });

  test('treats an unknown or malformed view name as absent and still runs the tool', async () => {
    const { client, attempts, project } = await setupObserved();

    for (const view of ['nope', 42, null, ['issues'], { name: 'issues' }]) {
      const result = await callModernTool(client, {
        name: 'app_get_issue',
        arguments: {
          project_id: project.id,
          id: 'rls_disabled_in_public',
          category: 'security',
        },
        _meta: { [VIEW_NAME_META_KEY]: view },
      });
      if (isInputRequiredResult(result)) throw new Error('expected result');
      expect(result.isError, JSON.stringify(view)).toBeFalsy();
    }

    const calls = toolCalls(attempts);
    expect(calls).toHaveLength(5);
    for (const call of calls) {
      expect(call.facts.filter((f) => f.kind === 'mcp_apps_tool_call')).toEqual(
        [{ kind: 'mcp_apps_tool_call', apps_enabled: true, trigger: 'ui' }]
      );
    }
  });

  test('records ui for a tool with no UI metadata when the request names a view', async () => {
    const { client, attempts } = await setupObserved();

    const result = await callModernTool(client, {
      name: 'list_projects',
      arguments: {},
      _meta: { [VIEW_NAME_META_KEY]: 'create_project' },
    });
    if (isInputRequiredResult(result)) throw new Error('expected result');
    expect(result.isError).toBeFalsy();

    const [call] = toolCalls(attempts);
    expect(call?.context).toEqual({
      method: 'tools/call',
      tool: 'other',
    });
    expect(call?.facts).toEqual([
      {
        kind: 'mcp_apps_tool_call',
        view: 'create_project',
        apps_enabled: true,
        trigger: 'ui',
      },
    ]);
  });

  test('records one ui fact and mints no view instance ID for a view-opening tool that names a view', async () => {
    const { client, attempts, project } = await setupObserved();
    const viewInstanceId = crypto.randomUUID();

    const result = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
      _meta: {
        [VIEW_NAME_META_KEY]: 'issues',
        [VIEW_INSTANCE_ID_META_KEY]: viewInstanceId,
      },
    });
    if (isInputRequiredResult(result)) throw new Error('expected result');
    expect(result.isError).toBeFalsy();
    expect(result._meta?.[VIEW_INSTANCE_ID_META_KEY]).toBeUndefined();

    const [call] = toolCalls(attempts);
    const appFacts = call?.facts.filter((f) => f.kind === 'mcp_apps_tool_call');
    expect(appFacts).toEqual([
      {
        kind: 'mcp_apps_tool_call',
        view: 'issues',
        view_instance_id: viewInstanceId,
        apps_enabled: true,
        trigger: 'ui',
      },
    ]);
  });

  test('records apps_enabled=false on app-only tools called during rollback drain', async () => {
    const { client, attempts, project } = await setupObserved({
      experimentalApps: false,
    });
    // A view opened before the rollback still sends its ID.
    const viewInstanceId = crypto.randomUUID();

    for (const request of [
      {
        name: 'app_paginate_issues',
        arguments: { project_id: project.id, type: 'all' },
      },
      {
        name: 'app_get_issue',
        arguments: {
          project_id: project.id,
          id: 'rls_disabled_in_public',
          category: 'security',
        },
      },
    ]) {
      const result = await callModernTool(client, {
        ...request,
        _meta: {
          [VIEW_NAME_META_KEY]: 'issues',
          [VIEW_INSTANCE_ID_META_KEY]: viewInstanceId,
        },
      });
      if (isInputRequiredResult(result)) throw new Error('expected result');
      expect(result.isError, request.name).toBeFalsy();
    }

    const calls = toolCalls(attempts);
    expect(calls.map((a) => a.context)).toEqual([
      { method: 'tools/call', tool: 'app_paginate_issues' },
      { method: 'tools/call', tool: 'app_get_issue' },
    ]);
    for (const call of calls) {
      expect(call.facts[0]).toEqual({
        kind: 'mcp_apps_tool_call',
        view: 'issues',
        view_instance_id: viewInstanceId,
        apps_enabled: false,
        trigger: 'ui',
      });
    }
  });

  test('skips view_instance_id on input_required and mints it on completed create_branch', async () => {
    const { client, attempts, project } = await setupObserved({
      capabilities: {
        ...APPS_CAPABILITIES,
        elicitation: { form: {} },
      },
      elicitation: true,
    });

    const elicitation = await callModernTool(client, {
      name: 'create_project',
      arguments: {
        name: 'SECRET_PROJECT_NAME',
        region: 'us-east-1',
        organization_id: project.organization_id,
      },
    });
    expect(isInputRequiredResult(elicitation)).toBe(true);
    const firstCreateAttempt = toolCalls(attempts)[0];
    expect(firstCreateAttempt?.context).toEqual({
      method: 'tools/call',
      tool: 'create_project',
    });
    expect(firstCreateAttempt?.facts).toContainEqual({
      kind: 'mcp_apps_tool_call',
      view: 'create_project',
      apps_enabled: true,
      trigger: 'agent',
    });

    const confirmResult = await callModernTool(client, {
      name: 'confirm_cost',
      arguments: {
        type: 'branch',
        recurrence: 'hourly',
        amount: 0.01344,
      },
    });
    if (isInputRequiredResult(confirmResult)) {
      throw new Error('expected result');
    }
    const confirmText = confirmResult.content[0];
    if (confirmText?.type !== 'text') throw new Error('expected text');
    const { confirmation_id: confirmCostId } = JSON.parse(confirmText.text) as {
      confirmation_id: string;
    };

    const branchResult = await callModernTool(client, {
      name: 'create_branch',
      arguments: {
        project_id: project.id,
        name: 'SECRET_BRANCH_NAME',
        confirm_cost_id: confirmCostId,
      },
    });
    if (isInputRequiredResult(branchResult)) throw new Error('expected result');
    expect(branchResult.isError).toBeUndefined();
    const branchViewId = branchResult._meta?.[VIEW_INSTANCE_ID_META_KEY];
    expect(branchViewId).toEqual(expect.stringMatching(UUID_RE));
    expect(toolCalls(attempts)[2]?.facts).toContainEqual({
      kind: 'mcp_apps_tool_call',
      view: 'create_branch',
      view_instance_id: branchViewId,
      apps_enabled: true,
      trigger: 'agent',
    });
  });

  test('names the tools of MCP Apps views in the context and leaves other tools as other', async () => {
    const { client, attempts, project } = await setupObserved();

    for (const request of [
      { name: 'show_issues', arguments: { project_id: project.id } },
      {
        name: 'app_paginate_issues',
        arguments: { project_id: project.id, type: 'all' },
      },
      {
        name: 'app_get_issue',
        arguments: {
          project_id: project.id,
          id: 'rls_disabled_in_public',
          category: 'security',
        },
      },
      { name: 'get_issues', arguments: { project_id: project.id } },
      { name: 'list_projects', arguments: {} },
    ]) {
      await callModernTool(client, request);
    }

    expect(toolCalls(attempts).map((a) => a.context)).toEqual([
      { method: 'tools/call', tool: 'show_issues' },
      { method: 'tools/call', tool: 'app_paginate_issues' },
      { method: 'tools/call', tool: 'app_get_issue' },
      { method: 'tools/call', tool: 'other' },
      { method: 'tools/call', tool: 'other' },
    ]);
  });

  test('records advisor summary on get_issues and get_advisors', async () => {
    const { platform } = createTestPlatform();
    const { client, attempts, project } = await setupObserved({ platform });

    await callModernTool(client, {
      name: 'get_issues',
      arguments: { project_id: project.id, severity: 'critical' },
    });
    await callModernTool(client, {
      name: 'get_advisors',
      arguments: { project_id: project.id, type: 'security' },
    });

    // get_issues counts reflect the full read before severity filtering
    expect(toolCalls(attempts)[0]?.facts).toContainEqual({
      kind: 'mcp_apps_issues',
      total_count: 3,
      error_count: 1,
      warning_count: 1,
      info_count: 1,
      security_count: 1,
      performance_count: 2,
      health_count: 0,
      unavailable_checks: [],
    });

    expect(toolCalls(attempts)[1]?.facts).toContainEqual({
      kind: 'mcp_apps_issues',
      total_count: 1,
      error_count: 1,
      warning_count: 0,
      info_count: 0,
      security_count: 1,
      performance_count: 0,
      health_count: 0,
      unavailable_checks: [],
    });

    const { platform: weirdPlatform } = createTestPlatform({
      rawAdvisorResult: { unexpected: true },
    });
    const { client: weirdClient, attempts: weirdAttempts } =
      await setupObserved({ platform: weirdPlatform });
    const weirdResult = await callModernTool(weirdClient, {
      name: 'get_advisors',
      arguments: { project_id: project.id, type: 'security' },
    });
    if (isInputRequiredResult(weirdResult)) throw new Error('expected result');
    expect(weirdResult.isError).toBeUndefined();
    expect(toolCalls(weirdAttempts)[0]?.facts).toEqual([]);
  });

  test.each(['security', 'performance', 'health'] as const)(
    'records unavailable_checks when the adapter throws (%s)',
    async (type) => {
      const getAdvisors = vi.fn(
        async (
          _projectId: string,
          options?: { includeUnavailable?: boolean }
        ) => {
          if (!options?.includeUnavailable) {
            throw new Error('Advisor query timed out');
          }
          return {
            lints: [
              {
                name: 'advisor_check_unavailable',
                title: 'Advisor check unavailable',
                description: 'Timed out.',
                detail: 'Timed out.',
                level: 'WARN',
              },
            ],
          };
        }
      );
      const platform: SupabasePlatform = {
        debugging: {
          async getLogs() {
            return [];
          },
          getSecurityAdvisors: getAdvisors,
          getPerformanceAdvisors: getAdvisors,
          getHealthAdvisors: getAdvisors,
        },
      };
      const { client, attempts, project } = await setupObserved({ platform });

      const result = await callModernTool(client, {
        name: 'get_advisors',
        arguments: { project_id: project.id, type },
      });
      if (isInputRequiredResult(result)) throw new Error('expected result');
      expect(result.isError).toBe(true);
      expect(getAdvisors).toHaveBeenCalledWith(project.id);
      expect(toolCalls(attempts)[0]?.facts).toEqual([
        {
          kind: 'mcp_apps_issues',
          total_count: 0,
          error_count: 0,
          warning_count: 0,
          info_count: 0,
          security_count: 0,
          performance_count: 0,
          health_count: 0,
          unavailable_checks: [type],
        },
      ]);
    }
  );

  test('skips unavailable_checks on get_advisors when the adapter throws a propagated error', async () => {
    const { platform } = createTestPlatform({
      healthError: Object.assign(new Error('Forbidden'), { status: 403 }),
    });
    const { client, attempts, project } = await setupObserved({ platform });

    const result = await callModernTool(client, {
      name: 'get_advisors',
      arguments: { project_id: project.id, type: 'health' },
    });
    if (isInputRequiredResult(result)) throw new Error('expected result');
    expect(result.isError).toBe(true);
    expect(toolCalls(attempts)[0]?.facts).toEqual([]);
  });

  test('omits view_instance_id when show_issues throws an error', async () => {
    const { platform } = createTestPlatform({
      healthError: Object.assign(new Error('Unauthorized'), { status: 401 }),
    });
    const { client, attempts, project } = await setupObserved({ platform });

    const result = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
    });
    if (isInputRequiredResult(result)) throw new Error('expected result');
    expect(result.isError).toBe(true);
    expect(result._meta?.[VIEW_INSTANCE_ID_META_KEY]).toBeUndefined();
    expect(toolCalls(attempts)[0]?.facts).toContainEqual({
      kind: 'mcp_apps_tool_call',
      view: 'issues',
      apps_enabled: true,
      trigger: 'agent',
    });
  });

  test('omits view_instance_id and records unavailable check when show_issues returns isError for all checks unavailable', async () => {
    const { platform } = createTestPlatform({
      healthError: new Error('Health advisor unavailable'),
    });
    const { client, attempts, project } = await setupObserved({ platform });

    const result = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id, type: 'health' },
    });
    if (isInputRequiredResult(result)) throw new Error('expected result');
    expect(result.isError).toBe(true);
    expect(result._meta?.[VIEW_INSTANCE_ID_META_KEY]).toBeUndefined();
    expect(toolCalls(attempts)[0]?.facts).toEqual([
      {
        kind: 'mcp_apps_issues',
        total_count: 0,
        error_count: 0,
        warning_count: 0,
        info_count: 0,
        security_count: 0,
        performance_count: 0,
        health_count: 0,
        unavailable_checks: ['health'],
      },
      {
        kind: 'mcp_apps_tool_call',
        view: 'issues',
        apps_enabled: true,
        trigger: 'agent',
      },
    ]);
  });

  test('omits view_instance_id on direct isError CallToolResult from confirmation resume', async () => {
    const { client, attempts, project } = await setupObserved({
      capabilities: {
        ...APPS_CAPABILITIES,
        elicitation: { form: {} },
      },
      elicitation: true,
    });

    const first = await callModernTool(client, {
      name: 'create_project',
      arguments: {
        name: 'my-app',
        region: 'us-east-1',
        organization_id: project.organization_id,
      },
    });
    if (!isInputRequiredResult(first)) {
      throw new Error('expected input_required');
    }

    const resumed = await callModernTool(client, {
      name: 'create_project',
      arguments: {
        name: 'different-app',
        region: 'us-east-1',
        organization_id: project.organization_id,
      },
      requestState: first.requestState,
      inputResponses: { confirm_cost: { action: 'accept', content: {} } },
    });
    if (isInputRequiredResult(resumed)) throw new Error('expected result');
    expect(resumed.isError).toBe(true);
    expect(resumed._meta?.[VIEW_INSTANCE_ID_META_KEY]).toBeUndefined();
    expect(toolCalls(attempts)[1]?.facts).toContainEqual({
      kind: 'mcp_apps_tool_call',
      view: 'create_project',
      apps_enabled: true,
      trigger: 'agent',
    });
  });

  test('omits view_instance_id and records apps_enabled=false when experimentalApps is off or client lacks apps capability', async () => {
    for (const options of [
      { experimentalApps: false, capabilities: APPS_CAPABILITIES },
      { experimentalApps: true, capabilities: {} as ClientCapabilities },
    ]) {
      const { client, attempts, project } = await setupObserved(options);

      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      expect(names).not.toContain('show_issues');
      expect(names).not.toContain('app_paginate_issues');

      const confirmResult = await callModernTool(client, {
        name: 'confirm_cost',
        arguments: { type: 'branch', recurrence: 'hourly', amount: 0.01344 },
      });
      if (isInputRequiredResult(confirmResult))
        throw new Error('expected result');
      const confirmText = confirmResult.content[0];
      if (confirmText?.type !== 'text') throw new Error('expected text');
      const { confirmation_id: confirmCostId } = JSON.parse(
        confirmText.text
      ) as { confirmation_id: string };

      const result = await callModernTool(client, {
        name: 'create_branch',
        arguments: {
          project_id: project.id,
          name: 'SECRET_BRANCH_NAME',
          confirm_cost_id: confirmCostId,
        },
      });
      if (isInputRequiredResult(result)) throw new Error('expected result');
      expect(result.isError).toBeUndefined();
      expect(result._meta?.[VIEW_INSTANCE_ID_META_KEY]).toBeUndefined();
      if (options.capabilities === APPS_CAPABILITIES) {
        expect(result._meta?.[DASHBOARD_URL_META_KEY]).toBe(
          'https://supabase.com/dashboard'
        );
      } else {
        expect(result._meta?.[DASHBOARD_URL_META_KEY]).toBeUndefined();
      }
      expect(toolCalls(attempts)[1]?.facts).toContainEqual({
        kind: 'mcp_apps_tool_call',
        view: 'create_branch',
        apps_enabled: false,
        trigger: 'agent',
      });
      await harness.close();
    }
  });

  test('keeps telemetry facts payload-free across completed operations', async () => {
    const { client, attempts, project } = await setupObserved();

    const confirmResult = await callModernTool(client, {
      name: 'confirm_cost',
      arguments: { type: 'branch', recurrence: 'hourly', amount: 0.01344 },
    });
    if (isInputRequiredResult(confirmResult))
      throw new Error('expected result');
    const confirmText = confirmResult.content[0];
    if (confirmText?.type !== 'text') throw new Error('expected text');
    const { confirmation_id: confirmCostId } = JSON.parse(confirmText.text) as {
      confirmation_id: string;
    };

    const issuesView = await callModernTool(client, {
      name: 'show_issues',
      arguments: { project_id: project.id },
    });
    const issuesText = await callModernTool(client, {
      name: 'get_issues',
      arguments: { project_id: project.id },
    });
    const branch = await callModernTool(client, {
      name: 'create_branch',
      arguments: {
        project_id: project.id,
        name: 'SECRET_BRANCH_NAME',
        confirm_cost_id: confirmCostId,
      },
    });

    for (const r of [issuesView, issuesText, branch]) {
      if (isInputRequiredResult(r)) throw new Error('expected result');
      expect(r.isError).toBeUndefined();
    }

    const serialized = JSON.stringify(attempts.flatMap((a) => a.facts));
    for (const sensitive of [
      'SECRET_PROJECT_NAME',
      'SECRET_BRANCH_NAME',
      'SECRET_ORG_NAME',
      'SECRET_TABLE_NAME',
      'SECRET_COLUMN_NAME',
      'SECRET_INDEX_NAME',
      'proj_secret_id',
      'rls_disabled_in_public',
    ]) {
      expect(serialized).not.toContain(sensitive);
    }
  });
});
