import {
  isInputRequiredResult,
  type CallToolRequestParams,
  type CallToolResult,
  type ClientCapabilities,
  type InputRequiredResult,
  type InputResponses,
} from '@modelcontextprotocol/client';
import { afterEach, expect, vi } from 'vitest';
import { callModernTool, createServerHarness } from './server-harness.js';
import type {
  ObservationContext,
  ObservationEnd,
  ObservationFact,
  RequestObserver,
} from '../src/index.js';
import type {
  Branch,
  Project,
  SupabasePlatform,
} from '../src/platform/types.js';
import type { SupabaseMcpServerOptions } from '../src/server.js';

const confirmation = {
  requestState: {
    key: 'a'.repeat(32),
    principal: 'PRIVATE_PRINCIPAL',
  },
  confirmation: {
    enabledTools: ['create_project', 'create_branch'],
    ttlSeconds: 60,
  },
} satisfies NonNullable<SupabaseMcpServerOptions['elicitation']>;
const form: ClientCapabilities = { elicitation: { form: {} } };
const tools = ['create_project', 'create_branch'] as const;
type CostTool = (typeof tools)[number];
type Attempt = {
  context: ObservationContext;
  facts: ObservationFact[];
  ends: ObservationEnd[];
};
const harness = createServerHarness();

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await harness.close();
});

function fakePlatform() {
  const project: Project = {
    id: 'PRIVATE_PROJECT',
    ref: 'PRIVATE_PROJECT',
    organization_id: 'PRIVATE_ORG',
    organization_slug: 'PRIVATE_SLUG',
    name: 'PRIVATE_NAME',
    status: 'ACTIVE_HEALTHY',
    created_at: '2026-01-01',
    region: 'us-east-1',
  };
  const branch: Branch = {
    id: 'PRIVATE_BRANCH',
    name: 'PRIVATE_NAME',
    project_ref: 'PRIVATE_BRANCH_REF',
    parent_project_ref: project.id,
    is_default: false,
    persistent: false,
    status: 'CREATING_PROJECT',
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
  };
  const createProject = vi.fn(async () => project);
  const createBranch = vi.fn(async () => branch);
  const platform = {
    account: {
      listOrganizations: vi.fn(async () => []),
      getOrganization: vi.fn(async () => ({
        id: 'PRIVATE_ORG',
        name: 'PRIVATE_ORG_NAME',
        plan: 'pro',
        allowed_release_channels: [],
        opt_in_tags: [],
      })),
      listProjects: vi.fn(async () => [project]),
      getProject: vi.fn(async () => project),
      createProject,
      pauseProject: vi.fn(async () => {}),
      restoreProject: vi.fn(async () => {}),
    },
    branching: {
      createBranch,
      listBranches: vi.fn(async () => []),
      deleteBranch: vi.fn(async () => {}),
      mergeBranch: vi.fn(async () => {}),
      resetBranch: vi.fn(async () => {}),
      rebaseBranch: vi.fn(async () => {}),
    },
    database: {
      executeSql: vi.fn(async () => []),
      applyMigration: vi.fn(async () => {}),
      listMigrations: vi.fn(async () => []),
    },
  } satisfies SupabasePlatform;
  return { platform, project, branch, createProject, createBranch };
}

async function setup(
  options: {
    legacy?: boolean;
    capabilities?: ClientCapabilities;
    configured?: boolean;
    injected?: boolean;
    readOnly?: boolean;
    observer?: RequestObserver;
    onToolCall?: SupabaseMcpServerOptions['onToolCall'];
    platform?: SupabasePlatform;
    features?: SupabaseMcpServerOptions['features'];
    elicitation?: SupabaseMcpServerOptions['elicitation'];
  } = {}
) {
  const fake = fakePlatform();
  const attempts: Attempt[] = [];
  const observer: RequestObserver =
    options.observer ??
    ((context) => {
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
    });
  const serverOptions: SupabaseMcpServerOptions = {
    platform: options.platform ?? fake.platform,
    features: options.features ?? ['account', 'branching', 'database'],
    projectId: options.injected ? fake.project.id : undefined,
    readOnly: options.readOnly,
    elicitation:
      options.elicitation ??
      (options.configured === false ? undefined : confirmation),
    observer,
    onToolCall: options.onToolCall,
  };
  const { client } = await (options.legacy
    ? harness.setup
    : harness.setupModern)({
    ...serverOptions,
    clientCapabilities: options.capabilities ?? form,
  });
  attempts.length = 0;
  function args(name: CostTool): Record<string, unknown> {
    return name === 'create_project'
      ? {
          name: 'PRIVATE_NAME',
          region: 'us-east-1',
          organization_id: 'PRIVATE_ORG',
        }
      : {
          name: 'PRIVATE_NAME',
          ...(options.injected ? {} : { project_id: fake.project.id }),
        };
  }
  async function call(
    name: CostTool,
    extra: Partial<CallToolRequestParams> &
      Pick<InputRequiredResult, 'requestState'> & {
        inputResponses?: InputResponses;
      } = {}
  ) {
    return callModernTool(client, { name, arguments: args(name), ...extra });
  }
  function operation(name: CostTool) {
    return name === 'create_project' ? fake.createProject : fake.createBranch;
  }
  return { ...fake, client, attempts, args, call, operation };
}

function issued(
  result: CallToolResult | InputRequiredResult
): InputRequiredResult {
  expect(isInputRequiredResult(result)).toBe(true);
  if (!isInputRequiredResult(result))
    throw new Error('expected input_required');
  return result;
}
function factBuilders(
  feature: Extract<
    ObservationFact,
    { kind: 'confirmation_decision' }
  >['feature']
) {
  function decision(
    route: Extract<ObservationFact, { kind: 'confirmation_decision' }>['route'],
    reason: Extract<
      ObservationFact,
      { kind: 'confirmation_decision' }
    >['reason']
  ): ObservationFact {
    return { kind: 'confirmation_decision', feature, route, reason };
  }
  function required(
    reason: Extract<ObservationFact, { kind: 'input_required' }>['reason']
  ): ObservationFact {
    return { kind: 'input_required', feature, mode: 'form', reason };
  }
  function validation(
    result: Extract<ObservationFact, { kind: 'resume_validation' }>['result']
  ): ObservationFact {
    return { kind: 'resume_validation', feature, result };
  }
  // `input_response` also carries timing (`elapsed_ms`, `instant`) taken from
  // the wall clock; these flow tests don't control it, so they match only the
  // action. confirmation-instant-cancel.test.ts pins the timing fields.
  function response(
    action: Extract<ObservationFact, { kind: 'input_response' }>['action']
  ): unknown {
    return expect.objectContaining({ kind: 'input_response', feature, action });
  }
  const started: ObservationFact = {
    kind: 'operation',
    feature,
    disposition: 'started',
  };
  function operationEnd(
    disposition: Extract<
      ObservationFact,
      { kind: 'operation'; durationMs: number }
    >['disposition']
  ) {
    return {
      kind: 'operation',
      feature,
      disposition,
      durationMs: expect.any(Number),
    };
  }
  return { decision, required, validation, response, started, operationEnd };
}
function assertAttempt(
  attempt: Attempt | undefined,
  name: Extract<ObservationContext, { method: 'tools/call' }>['tool'],
  facts: unknown[],
  result: ObservationEnd['result']
) {
  const expectedFacts =
    name === 'create_project' || name === 'create_branch'
      ? [
          {
            kind: 'mcp_apps_tool_call',
            view: name,
            apps_enabled: false,
            trigger: 'agent',
          },
          ...facts,
        ]
      : facts;
  expect(attempt).toEqual({
    context: { method: 'tools/call', tool: name },
    facts: expectedFacts,
    ends: [{ result, durationMs: expect.any(Number) }],
  });
  for (const event of [...attempt!.facts, ...attempt!.ends]) {
    if ('durationMs' in event) {
      expect(Number.isFinite(event.durationMs)).toBe(true);
      expect(event.durationMs).toBeGreaterThanOrEqual(0);
    }
  }
}

export {
  form,
  tools,
  setup,
  issued,
  factBuilders,
  assertAttempt,
  fakePlatform,
};
