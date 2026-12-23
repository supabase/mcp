import {
  inputRequired,
  type RequestStateCodec,
  type ServerContext,
} from '@modelcontextprotocol/server';
import {
  type ToolObservation,
  tool,
  ToolCallerError,
} from '@supabase/mcp-utils';
import type { ObservationFact } from '../observation.js';
import { z } from 'zod/v4';
import type { developmentToolDefs } from './development-tools.js';
import type { edgeFunctionToolDefs } from './edge-function-tools.js';
import type { ToolDefs } from './util.js';
import {
  actionOnlyElicitationSchema,
  callBeforeConfirmingDescription,
  checkConfirmationState,
  confirmCostIdDescription,
  isFormCapable,
  observeOperation,
  missingConfirmCostIdMessage,
  optionalConfirmCostIdDescription,
  projectCostStateSchema,
  type ElicitationState,
} from './confirmation.js';
import type { AccountOperations } from '../platform/types.js';
import { organizationSchema, projectSchema } from '../platform/types.js';
import { CREATE_PROJECT_UI_URI } from '../resources/app-resources.js';
import { getBranchCost, getNextProjectCost } from '../pricing.js';
import { AWS_REGION_CODES } from '../regions.js';
import { hashObject } from '../util.js';

type AccountToolsOptions = {
  account: AccountOperations;
  readOnly?: boolean;
  /**
   * Enables confirmation via elicitation inside `create_project` for clients
   * that declare per-request form capability (see `isFormCapable`). Absent,
   * `create_project` keeps requiring `confirm_cost_id` from `confirm_cost`
   * unchanged.
   */
  confirmation?: {
    codec: RequestStateCodec<ElicitationState>;
  };
  availableFeatures?: { development?: boolean; functions?: boolean };
};

const getProjectTool: keyof typeof accountToolDefs = 'get_project';
const projectUrlTool: keyof typeof developmentToolDefs = 'get_project_url';
const publishableKeysTool: keyof typeof developmentToolDefs =
  'get_publishable_keys';
const deployEdgeFunctionTool: keyof typeof edgeFunctionToolDefs =
  'deploy_edge_function';

/** Has the agent match the project to the user's app before its first write. */
function matchProjectNextStep(projectCount: number) {
  const whenUnnamed =
    projectCount === 1
      ? 'If it names none, continue with this project.'
      : 'If it names none, ask the user which project to change.';
  return `Before changing a project, confirm it is the one the user's app uses. Search the whole workspace, including dotfiles, for a project ref: 20 lowercase letters or digits, often as <ref>.supabase.co or --project-ref. Env files, client code, supabase/, CI config and docs can all name it. It is public, so read it unredacted. If the workspace names a ref that is not listed here, change nothing and tell the user both refs. ${whenUnnamed}`;
}

const connectNextStep = `Once ${getProjectTool} reports status ACTIVE_HEALTHY, call ${projectUrlTool} and ${publishableKeysTool} to connect the user's app to this project.`;
const edgeFunctionNextStep = `If the app needs server-side logic (webhooks, or calls to third-party APIs that need secrets), deploy it with ${deployEdgeFunctionTool}.`;

const listOrganizationsInputSchema = z.object({});

const listOrganizationsOutputSchema = z.object({
  organizations: z.array(
    z.object({
      id: z.string(),
      slug: z.string(),
      name: z.string(),
    })
  ),
});

const getOrganizationInputSchema = z.object({
  id: z.string().describe('The organization ID'),
});

const getOrganizationOutputSchema = organizationSchema;

const listProjectsInputSchema = z.object({});

const listProjectsOutputSchema = z.object({
  projects: z.array(projectSchema),
  next_steps: z.array(z.string()).optional(),
});

const getProjectInputSchema = z.object({
  id: z.string().describe('The project ID'),
});

const getProjectOutputSchema = projectSchema;

const getCostInputSchema = z.object({
  type: z.enum(['project', 'branch']),
  organization_id: z
    .string()
    .describe('The organization ID. Always ask the user.'),
});

const getCostOutputSchema = z.object({
  type: z.enum(['project', 'branch']),
  amount: z.number().describe('Cost in USD'),
  recurrence: z.enum(['hourly', 'monthly']),
});

const confirmCostInputSchema = z.object({
  type: z.enum(['project', 'branch']),
  recurrence: z.enum(['hourly', 'monthly']),
  amount: z.number(),
});

const confirmCostOutputSchema = z.object({
  confirmation_id: z.string(),
});

const createProjectInputSchema = z.object({
  name: z.string().describe('The name of the project'),
  region: z
    .enum(AWS_REGION_CODES)
    .describe('The region to create the project in.'),
  organization_id: z.string(),
  confirm_cost_id: z
    .string({
      error: (issue) =>
        issue.input === undefined ? missingConfirmCostIdMessage : undefined,
    })
    .describe(confirmCostIdDescription),
});

const createProjectOutputSchema = projectSchema.extend({
  next_steps: z.array(z.string()).optional(),
});

const createProjectInputSchemaWithElicitation = createProjectInputSchema.extend(
  {
    confirm_cost_id: z
      .string()
      .optional()
      .describe(optionalConfirmCostIdDescription),
  }
);

const pauseProjectInputSchema = z.object({
  project_id: z.string(),
});

const pauseProjectOutputSchema = z.object({
  success: z.boolean(),
});

const restoreProjectInputSchema = z.object({
  project_id: z.string(),
});

const restoreProjectOutputSchema = z.object({
  success: z.boolean(),
});

export const accountToolDefs = {
  list_organizations: {
    description: 'Lists all organizations that the user is a member of.',
    parameters: listOrganizationsInputSchema,
    outputSchema: listOrganizationsOutputSchema,
    annotations: {
      title: 'List organizations',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  get_organization: {
    description:
      'Gets details for an organization. Includes subscription plan.',
    parameters: getOrganizationInputSchema,
    outputSchema: getOrganizationOutputSchema,
    annotations: {
      title: 'Get organization details',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  list_projects: {
    description:
      'Lists all Supabase projects for the user. Use this to help discover the project ID of the project that the user is working on.',
    parameters: listProjectsInputSchema,
    outputSchema: listProjectsOutputSchema,
    annotations: {
      title: 'List projects',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  get_project: {
    description:
      'Gets details for a Supabase project. `status` is `ACTIVE_HEALTHY` when the project is ready for database tools; other values such as `COMING_UP`, `RESTORING`, or `INACTIVE` (paused) mean database calls will fail or time out.',
    parameters: getProjectInputSchema,
    outputSchema: getProjectOutputSchema,
    annotations: {
      title: 'Get project details',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  get_cost: {
    description:
      'Gets the cost of creating a new project or branch. Never assume organization as costs can be different for each. Always repeat the cost to the user and confirm their understanding before proceeding.',
    parameters: getCostInputSchema,
    outputSchema: getCostOutputSchema,
    annotations: {
      title: 'Get cost of new resources',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  confirm_cost: {
    description:
      'Returns a confirmation ID for the cost of a new project or branch returned by `get_cost`. Only call this after the user has explicitly agreed to that cost in the conversation. Pass the ID to `create_project` or `create_branch`.',
    parameters: confirmCostInputSchema,
    outputSchema: confirmCostOutputSchema,
    annotations: {
      title: 'Confirm cost understanding',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  create_project: {
    description: `Creates a new Supabase project, which can add to the organization's bill. The user must agree to any nonzero quoted cost before the project is created. ${callBeforeConfirmingDescription} A project quoted at $0 may be created without a cost-confirmation form. Always ask the user which organization to create the project in. The project can take a few minutes to initialize. Call \`get_project\`, waiting a few seconds between checks, until \`status\` is \`ACTIVE_HEALTHY\` before running SQL, migrations, or other database tools against it. If \`status\` becomes \`INIT_FAILED\` or \`REMOVED\`, stop and tell the user.`,
    parameters: createProjectInputSchema,
    outputSchema: createProjectOutputSchema,
    _meta: { ui: { resourceUri: CREATE_PROJECT_UI_URI } },
    annotations: {
      title: 'Create project',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  pause_project: {
    description: 'Pauses a Supabase project.',
    parameters: pauseProjectInputSchema,
    outputSchema: pauseProjectOutputSchema,
    annotations: {
      title: 'Pause project',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  restore_project: {
    description: 'Restores a Supabase project.',
    parameters: restoreProjectInputSchema,
    outputSchema: restoreProjectOutputSchema,
    annotations: {
      title: 'Restore project',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
} as const satisfies ToolDefs;

export function getAccountTools({
  account,
  readOnly,
  confirmation,
  availableFeatures,
}: AccountToolsOptions) {
  const nextSteps = [
    ...(availableFeatures?.development ? [connectNextStep] : []),
    ...(availableFeatures?.functions ? [edgeFunctionNextStep] : []),
  ];

  return {
    list_organizations: tool({
      ...accountToolDefs.list_organizations,
      execute: async () => {
        return { organizations: await account.listOrganizations() };
      },
    }),
    get_organization: tool({
      ...accountToolDefs.get_organization,
      execute: async ({ id: organizationId }) => {
        return await account.getOrganization(organizationId);
      },
    }),
    list_projects: tool({
      ...accountToolDefs.list_projects,
      execute: async () => {
        const projects = await account.listProjects();
        return projects.length > 0
          ? { projects, next_steps: [matchProjectNextStep(projects.length)] }
          : { projects };
      },
    }),
    get_project: tool({
      ...accountToolDefs.get_project,
      execute: async ({ id }) => {
        return await account.getProject(id);
      },
    }),
    get_cost: tool({
      ...accountToolDefs.get_cost,
      execute: async ({ type, organization_id }) => {
        switch (type) {
          case 'project':
            return await getNextProjectCost(account, organization_id);
          case 'branch':
            return getBranchCost();
          default:
            throw new Error(`Unknown cost type: ${type}`);
        }
      },
    }),
    confirm_cost: tool({
      ...accountToolDefs.confirm_cost,
      execute: async (cost) => {
        return { confirmation_id: await hashObject(cost) };
      },
    }),
    create_project: tool({
      ...accountToolDefs.create_project,
      parameters: confirmation
        ? createProjectInputSchemaWithElicitation
        : createProjectInputSchema,
      execute: async (
        {
          name,
          region,
          organization_id,
          confirm_cost_id,
        }: z.infer<typeof createProjectInputSchemaWithElicitation>,
        ctx: ServerContext,
        observation?: ToolObservation<ObservationFact>
      ) => {
        const receivedAt = Date.now();
        const createProject = async (
          options: Parameters<AccountOperations['createProject']>[0]
        ) => {
          const project = await observeOperation(
            'cost',
            observation?.record,
            () => account.createProject(options)
          );
          return nextSteps.length > 0
            ? { ...project, next_steps: nextSteps }
            : project;
        };
        if (readOnly) {
          observation?.record({
            kind: 'confirmation_decision',
            feature: 'cost',
            route: 'blocked',
            reason: 'read_only',
          });
          throw new ToolCallerError(
            'Cannot create a project in read-only mode.'
          );
        }

        if (confirmation && isFormCapable(ctx)) {
          const { codec } = confirmation;
          const cost = await getNextProjectCost(account, organization_id);
          const state = ctx.mcpReq.requestState<unknown>();
          if (!state && cost.amount === 0) {
            observation?.record({
              kind: 'confirmation_decision',
              feature: 'cost',
              route: 'bypass',
              reason: 'zero_cost',
            });
            return await createProject({ name, region, organization_id });
          }

          observation?.record({
            kind: 'confirmation_decision',
            feature: 'cost',
            route: 'inline',
            reason: 'eligible',
          });

          const costSuffix = cost.recurrence === 'monthly' ? '/month' : '/hr';

          const askForConfirmation = async () => {
            return inputRequired({
              inputRequests: {
                confirm_cost: inputRequired.elicit({
                  mode: 'form',
                  message: [
                    `Project: $${cost.amount}${costSuffix} until deleted.`,
                    'Billed hourly while running; paused projects are not billed.',
                    'Standard rate, before plan allowances or exemptions.',
                  ].join('\n'),
                  requestedSchema: actionOnlyElicitationSchema,
                }),
              },
              requestState: await codec.mint(
                {
                  tool: 'create_project',
                  name,
                  region,
                  organization_id,
                  cost,
                  issued_at: Date.now(),
                },
                ctx
              ),
            });
          };

          const confirmationState = await checkConfirmationState({
            ctx,
            tool: 'create_project',
            schema: projectCostStateSchema,
            receivedAt,
            requestKey: 'confirm_cost',
            askForConfirmation,
            observation,
            argsMatch: (state) =>
              state.name === name &&
              state.region === region &&
              state.organization_id === organization_id,
            payloadMatch: (state) =>
              cost.amount === 0 ||
              (state.cost.type === cost.type &&
                state.cost.recurrence === cost.recurrence &&
                state.cost.amount === cost.amount),
            declinedText: 'Project creation was declined.',
          });
          switch (confirmationState.kind) {
            case 'reprompt':
            case 'terminal':
              return confirmationState.result;
            case 'proceed':
              return await createProject({
                name: confirmationState.state.name,
                region: confirmationState.state.region,
                organization_id: confirmationState.state.organization_id,
              });
          }
        }

        // Legacy clients only: form-capable clients returned above.
        const cost = await getNextProjectCost(account, organization_id);
        if (cost.amount === 0) {
          observation?.record({
            kind: 'confirmation_decision',
            feature: 'cost',
            route: 'bypass',
            reason: 'zero_cost',
          });
          return await createProject({ name, region, organization_id });
        }

        // Without this, a missing ID would hit the opaque hash-mismatch error below.
        if (!confirm_cost_id) {
          throw new ToolCallerError(missingConfirmCostIdMessage, {
            kind: 'confirmation_required',
          });
        }

        // confirmation is the server option enabling inline confirmation; legacy means no form support or no configuration.
        const reason = confirmation ? 'capability_missing' : 'not_configured';
        observation?.record({
          kind: 'confirmation_decision',
          feature: 'cost',
          route: 'legacy',
          reason,
        });
        const costHash = await hashObject(cost);
        if (costHash !== confirm_cost_id) {
          throw new ToolCallerError(
            'Cost confirmation ID does not match the expected cost of creating a project.',
            { kind: 'confirmation_required' }
          );
        }

        return await createProject({ name, region, organization_id });
      },
    }),
    pause_project: tool({
      ...accountToolDefs.pause_project,
      execute: async ({ project_id }) => {
        if (readOnly) {
          throw new ToolCallerError(
            'Cannot pause a project in read-only mode.'
          );
        }

        await account.pauseProject(project_id);
        return { success: true };
      },
    }),
    restore_project: tool({
      ...accountToolDefs.restore_project,
      execute: async ({ project_id }) => {
        if (readOnly) {
          throw new ToolCallerError(
            'Cannot restore a project in read-only mode.'
          );
        }

        await account.restoreProject(project_id);
        return { success: true };
      },
    }),
  };
}
