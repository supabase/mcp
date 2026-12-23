import { RESOURCE_URI_META_KEY } from '@modelcontextprotocol/ext-apps/server';
import {
  isCallToolResult,
  isInputRequiredResult,
  type ServerContext,
} from '@modelcontextprotocol/server';
import type { Tool } from '@supabase/mcp-utils';
import { z } from 'zod/v4';
import type { ObservationFact } from '../observation.js';
import {
  DASHBOARD_URL_META_KEY,
  getMcpAppViewForUri,
  type McpAppView,
  TELEMETRY_META_KEY,
  VIEW_INSTANCE_ID_META_KEY,
  VIEW_NAME_META_KEY,
} from './index.js';
import type { McpAppsTelemetry } from './telemetry.js';

type SupabaseTool = Tool<z.ZodObject, z.ZodObject, ObservationFact>;

export type WithAppViewOptions = {
  appsEnabled: boolean;
  supportsApps: boolean;
  dashboardUrl: string;
  telemetry?: McpAppsTelemetry.Config;
};

/**
 * Wraps every tool: adds MCP App view metadata to the results of tools that
 * declare a UI resource, strips that resource from the tool when apps are
 * disabled, and records `mcp_apps_tool_call` for calls that open a view or
 * that a view makes.
 */
export function withAppView(
  tool: SupabaseTool,
  { appsEnabled, supportsApps, dashboardUrl, telemetry }: WithAppViewOptions
): SupabaseTool {
  const uiUri = getToolUiResourceUri(tool._meta);
  const openedView = getMcpAppViewForUri(uiUri);
  const appOnly = isAppOnly(tool._meta);
  // A view-opening call mints the ID that the view sends on its tool calls.
  const viewInstanceIds =
    appsEnabled && openedView
      ? new WeakMap<ServerContext, string>()
      : undefined;

  // Who made the call decides what is recorded: a view, the agent, or nothing.
  const execute: SupabaseTool['execute'] = async (
    args,
    callCtx,
    observation
  ) => {
    const callingView = parseView(callCtx.mcpReq._meta?.[VIEW_NAME_META_KEY]);
    if (callingView || appOnly) {
      recordUiCall(callingView, appsEnabled, callCtx, observation);
      return tool.execute(args, callCtx, observation);
    }
    if (!openedView) {
      return tool.execute(args, callCtx, observation);
    }

    let viewInstanceId: string | undefined;
    try {
      const result = await tool.execute(args, callCtx, observation);
      if (
        viewInstanceIds &&
        !isInputRequiredResult(result) &&
        !(isCallToolResult(result) && result.isError)
      ) {
        viewInstanceId = crypto.randomUUID();
        viewInstanceIds.set(callCtx, viewInstanceId);
      }
      return result;
    } finally {
      observation?.record({
        kind: 'mcp_apps_tool_call',
        view: openedView,
        ...(viewInstanceId && { view_instance_id: viewInstanceId }),
        apps_enabled: appsEnabled,
        trigger: 'agent',
      });
    }
  };

  if (!tool._meta?.ui && uiUri === undefined) {
    return { ...tool, execute };
  }

  const originalResultMeta = tool.resultMeta;
  const resultMeta: SupabaseTool['resultMeta'] | undefined = supportsApps
    ? (result, callCtx) => {
        const base =
          typeof originalResultMeta === 'function'
            ? originalResultMeta(result, callCtx)
            : originalResultMeta;
        const viewInstanceId = viewInstanceIds?.get(callCtx);
        viewInstanceIds?.delete(callCtx);
        return {
          ...base,
          [DASHBOARD_URL_META_KEY]: dashboardUrl,
          ...(viewInstanceId && {
            [VIEW_INSTANCE_ID_META_KEY]: viewInstanceId,
            ...(telemetry && { [TELEMETRY_META_KEY]: { ...telemetry } }),
          }),
        };
      }
    : originalResultMeta;

  if (!appsEnabled) {
    const {
      ui: _ui,
      [RESOURCE_URI_META_KEY]: _uri,
      ...meta
    } = tool._meta ?? {};
    return {
      ...tool,
      _meta: Object.keys(meta).length > 0 ? meta : undefined,
      ...(resultMeta !== undefined && { resultMeta }),
      execute,
    };
  }

  return {
    ...tool,
    ...(resultMeta !== undefined && { resultMeta }),
    execute,
  };
}

/**
 * Records a call that a view made on the user's action in it (`ui`). During
 * rollback drain the tool is still callable, and `appsEnabled` is false.
 */
function recordUiCall(
  view: McpAppView | undefined,
  appsEnabled: boolean,
  callCtx: ServerContext,
  observation: Parameters<SupabaseTool['execute']>[2]
) {
  const viewInstanceId = parseViewInstanceId(
    callCtx.mcpReq._meta?.[VIEW_INSTANCE_ID_META_KEY]
  );
  observation?.record({
    kind: 'mcp_apps_tool_call',
    ...(view && { view }),
    ...(viewInstanceId && { view_instance_id: viewInstanceId }),
    apps_enabled: appsEnabled,
    trigger: 'ui',
  });
}

/** Every view name; the object type keeps this list in step with `McpAppView`. */
const MCP_APP_VIEWS = {
  issues: true,
  query: true,
  create_project: true,
  create_branch: true,
} satisfies Record<McpAppView, true>;

const viewSchema = z.enum(
  Object.keys(MCP_APP_VIEWS) as [McpAppView, ...McpAppView[]]
);

/** The view name a client sent, or `undefined` when it is not a known view. */
function parseView(value: unknown): McpAppView | undefined {
  const parsed = viewSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

const viewInstanceIdSchema = z.uuid();

function parseViewInstanceId(value: unknown): string | undefined {
  const parsed = viewInstanceIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Whether only views may call the tool: `_meta.ui.visibility` is `['app']`. */
function isAppOnly(meta: Record<string, unknown> | undefined) {
  const ui = meta?.ui;
  if (typeof ui !== 'object' || ui === null || !('visibility' in ui)) {
    return false;
  }
  const { visibility } = ui;
  return (
    Array.isArray(visibility) &&
    visibility.length === 1 &&
    visibility[0] === 'app'
  );
}

function getToolUiResourceUri(meta: Record<string, unknown> | undefined) {
  const ui = meta?.ui;
  if (typeof ui === 'object' && ui !== null && 'resourceUri' in ui) {
    return ui.resourceUri;
  }
  return meta?.[RESOURCE_URI_META_KEY];
}
